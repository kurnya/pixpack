//! Operasi berkas dan folder untuk proyek. Murni std, supaya mudah diuji.

use serde::Serialize;
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const IMG_EXT: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif", "ico", "tif", "tiff"];

#[derive(Debug, Serialize, PartialEq)]
pub struct FileInfo {
    pub rel: String,
    pub size: u64,
}

#[derive(Debug, Serialize, Default)]
pub struct Scan {
    pub folders: Vec<String>,
    pub files: Vec<FileInfo>,
}

fn is_image(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| IMG_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn walk(dir: &Path, prefix: &str, out: &mut Scan, depth: u32) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.filter_map(Result::ok).collect();
    entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
        if ft.is_dir() {
            out.folders.push(rel.clone());
            if depth < 32 {
                walk(&e.path(), &rel, out, depth + 1);
            }
        } else if is_image(&name) {
            // Hanya metadata. Isi berkas tidak dibaca, supaya Google Drive tidak mengunduh semuanya.
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            out.files.push(FileInfo { rel, size });
        }
    }
}

pub fn scan(root: &str) -> Result<Scan, String> {
    let p = Path::new(root);
    if !p.is_dir() {
        return Err(format!("Folder proyek tidak ditemukan: {root}. Mungkin dipindah, atau Google Drive belum tersambung."));
    }
    let mut s = Scan::default();
    walk(p, "", &mut s, 0);
    Ok(s)
}

fn err(e: io::Error) -> String {
    e.to_string()
}

pub fn unique(dir: &Path, name: &str) -> PathBuf {
    let mut p = dir.join(name);
    if !p.exists() {
        return p;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    p
}

pub fn make_dir(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if p.exists() {
        return Err(format!("Sudah ada: {path}"));
    }
    fs::create_dir_all(p).map_err(err)
}

pub fn rename(from: &str, to: &str) -> Result<(), String> {
    let (f, t) = (Path::new(from), Path::new(to));
    if t.exists() && from.to_lowercase() != to.to_lowercase() {
        return Err(format!("Sudah ada: {to}"));
    }
    fs::rename(f, t).map_err(err)
}

fn copy_dir_all(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let dest = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir_all(&e.path(), &dest)?;
        } else {
            fs::copy(e.path(), dest)?;
        }
    }
    Ok(())
}

fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// Pindahkan berkas atau folder ke `to_dir`. Nama bentrok diberi akhiran (2), (3), dst.
pub fn move_paths(items: &[String], to_dir: &str) -> Result<Vec<String>, String> {
    let dir = Path::new(to_dir);
    if !dir.is_dir() {
        return Err(format!("Folder tujuan tidak ada: {to_dir}"));
    }
    let mut out = Vec::new();
    for item in items {
        let src = Path::new(item);
        let name = src.file_name().and_then(|n| n.to_str()).ok_or("Nama tidak valid")?;
        if src.is_dir() && (norm(dir) == norm(src) || norm(dir).starts_with(&format!("{}/", norm(src)))) {
            return Err("Folder tidak bisa dipindah ke dalam dirinya sendiri.".into());
        }
        if src.parent().map(norm) == Some(norm(dir)) {
            out.push(item.clone());
            continue;
        }
        let dest = unique(dir, name);
        match fs::rename(src, &dest) {
            Ok(()) => {}
            Err(_) if src.is_file() => {
                fs::copy(src, &dest).map_err(err)?;
                fs::remove_file(src).map_err(err)?;
            }
            Err(e) => return Err(err(e)),
        }
        out.push(dest.to_string_lossy().into_owned());
    }
    Ok(out)
}

pub fn copy_files(srcs: &[String], to_dir: &str) -> Result<Vec<String>, String> {
    let dir = Path::new(to_dir);
    if !dir.is_dir() {
        return Err(format!("Folder tujuan tidak ada: {to_dir}"));
    }
    let mut out = Vec::new();
    for s in srcs {
        let src = Path::new(s);
        let name = src.file_name().and_then(|n| n.to_str()).ok_or("Nama tidak valid")?;
        let dest = unique(dir, name);
        fs::copy(src, &dest).map_err(|e| format!("{name}: {e}"))?;
        out.push(dest.to_string_lossy().into_owned());
    }
    Ok(out)
}

/// Pindahkan folder proyek ke lokasi baru, juga antar-drive. Sumber dibuang lewat Recycle Bin.
pub fn relocate_dir(from: &str, to: &str) -> Result<(), String> {
    let (f, t) = (Path::new(from), Path::new(to));
    if t.exists() {
        return Err(format!("Sudah ada: {to}"));
    }
    if norm(t).starts_with(&format!("{}/", norm(f))) {
        return Err("Proyek tidak bisa dipindah ke dalam foldernya sendiri.".into());
    }
    if let Some(parent) = t.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    if fs::rename(f, t).is_ok() {
        return Ok(());
    }
    copy_dir_all(f, t).map_err(err)?;
    trash::delete(f).map_err(|e| format!("Salinan sudah dibuat di {to}, tapi folder lama tidak bisa dibuang: {e}"))
}

pub fn trash_paths(paths: &[String]) -> Result<(), String> {
    trash::delete_all(paths).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("pixpack-fs-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn scan_empty_and_nested() {
        let d = tmp("scan");
        let s = scan(d.to_str().unwrap()).unwrap();
        assert!(s.folders.is_empty() && s.files.is_empty());
        fs::create_dir_all(d.join("a/b")).unwrap();
        fs::create_dir_all(d.join(".hidden")).unwrap();
        fs::write(d.join("a/b/x.PNG"), b"12345").unwrap();
        fs::write(d.join("a/note.txt"), b"x").unwrap();
        fs::write(d.join("root.jpg"), b"1").unwrap();
        let s = scan(d.to_str().unwrap()).unwrap();
        assert_eq!(s.folders, vec!["a", "a/b"]);
        let rels: Vec<_> = s.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, vec!["a/b/x.PNG", "root.jpg"]);
        assert_eq!(s.files[0].size, 5);
    }

    #[test]
    fn scan_missing_root_errors() {
        assert!(scan("/tidak/ada/sama/sekali").is_err());
    }

    #[test]
    fn make_rename_move() {
        let d = tmp("ops");
        let r = |p: &str| d.join(p).to_string_lossy().into_owned();
        make_dir(&r("satu")).unwrap();
        assert!(make_dir(&r("satu")).is_err());
        make_dir(&r("dua")).unwrap();
        rename(&r("satu"), &r("tiga")).unwrap();
        assert!(rename(&r("tiga"), &r("dua")).is_err());
        fs::write(d.join("dua/f.png"), b"a").unwrap();
        fs::write(d.join("tiga/f.png"), b"b").unwrap();
        let out = move_paths(&[r("tiga/f.png")], &r("dua")).unwrap();
        assert!(out[0].ends_with("f (2).png"));
        assert!(d.join("dua/f (2).png").exists() && !d.join("tiga/f.png").exists());
        // folder ke dalam dirinya sendiri ditolak
        make_dir(&r("tiga/anak")).unwrap();
        assert!(move_paths(&[r("tiga")], &r("tiga/anak")).is_err());
        // pindah folder biasa
        let out = move_paths(&[r("tiga")], &r("dua")).unwrap();
        assert!(d.join("dua/tiga/anak").is_dir() && out.len() == 1);
    }

    #[test]
    fn copy_and_relocate() {
        let d = tmp("copy");
        fs::write(d.join("a.png"), b"a").unwrap();
        fs::create_dir_all(d.join("t")).unwrap();
        let o = copy_files(&[d.join("a.png").to_string_lossy().into_owned()], d.join("t").to_str().unwrap()).unwrap();
        assert!(o[0].ends_with("a.png"));
        let o = copy_files(&[d.join("a.png").to_string_lossy().into_owned()], d.join("t").to_str().unwrap()).unwrap();
        assert!(o[0].ends_with("a (2).png"));
        relocate_dir(d.join("t").to_str().unwrap(), d.join("baru/t2").to_str().unwrap()).unwrap();
        assert!(d.join("baru/t2/a (2).png").exists() && !d.join("t").exists());
        assert!(relocate_dir(d.join("baru").to_str().unwrap(), d.join("baru/dalam").to_str().unwrap()).is_err());
    }
}
