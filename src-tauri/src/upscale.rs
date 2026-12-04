//! Upscale gambar lewat Real-ESRGAN (realesrgan-ncnn-vulkan) sebagai mesin terpisah.
//!
//! Mesin diunduh sekali dari rilis resmi, diperiksa SHA-256, lalu dijalankan sebagai proses
//! anak di GPU (Vulkan). Model hanya 4x, jadi 2x/8x/2K/4K dicapai dengan beberapa tahap
//! ditambah resize Lanczos.

use crate::convert::{self, Options, Target};
use image::{imageops::FilterType, DynamicImage};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    sync::mpsc,
    time::Duration,
};

/// Diset oleh tombol Batal; dibaca saat mesin berjalan.
static CANCEL: AtomicBool = AtomicBool::new(false);
pub const CANCELLED: &str = "Dibatalkan";
fn cancelled() -> bool {
    CANCEL.load(Ordering::Relaxed)
}

const URL: &str = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip";
const SHA256: &str = "abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d";
pub const ZIP_BYTES: u64 = 45_474_481;

#[cfg(windows)]
const EXE: &str = "realesrgan-ncnn-vulkan.exe";
#[cfg(not(windows))]
const EXE: &str = "realesrgan-ncnn-vulkan";

/// Berkas dari zip yang dipakai (nama di zip, nama di disk).
const KEEP: &[(&str, &str)] = &[
    ("realesrgan-ncnn-vulkan.exe", EXE),
    ("vcomp140.dll", "vcomp140.dll"),
    ("models/realesrgan-x4plus.param", "models/realesrgan-x4plus.param"),
    ("models/realesrgan-x4plus.bin", "models/realesrgan-x4plus.bin"),
    ("models/realesrgan-x4plus-anime.param", "models/realesrgan-x4plus-anime.param"),
    ("models/realesrgan-x4plus-anime.bin", "models/realesrgan-x4plus-anime.bin"),
];

/// Batas hasil agar RAM tidak habis (juta piksel) dan batas sisi WebP.
pub const MAX_MP: f64 = 150.0;
pub const WEBP_MAX: u32 = 16383;
const MAX_PASSES: u32 = 4;

// ------------------------------------------------------------------ mesin

pub fn have(dir: &Path) -> bool {
    dir.join(".ready").exists() && KEEP.iter().all(|(_, d)| dir.join(d).exists())
}

pub fn download(dir: &Path, mut progress: impl FnMut(u64, u64)) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    if have(dir) {
        return Ok(());
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = dir.join("mesin.zip.part");
    let resp = ureq::get(URL).call().map_err(|e| format!("gagal mengunduh mesin: {e}"))?;
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(ZIP_BYTES);
    let mut reader = resp.into_body().into_with_config().limit(u64::MAX).reader();
    let mut file = fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let (mut done, mut last) = (0u64, std::time::Instant::now());
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("unduhan terputus: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if last.elapsed().as_millis() >= 120 {
            progress(done, total);
            last = std::time::Instant::now();
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    progress(done, total);
    if format!("{:x}", hasher.finalize()) != SHA256 {
        let _ = fs::remove_file(&part);
        return Err("berkas mesin rusak (checksum tidak cocok). Coba unduh lagi.".into());
    }
    let r = extract(&part, dir);
    let _ = fs::remove_file(&part);
    r
}

fn extract(zip_path: &Path, dir: &Path) -> Result<(), String> {
    let f = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut z = zip::ZipArchive::new(f).map_err(|e| format!("zip tidak terbaca: {e}"))?;
    let _ = fs::remove_file(dir.join(".ready"));
    for (src, dst) in KEEP {
        let mut e = z.by_name(src).map_err(|_| format!("{src} tidak ada di paket mesin"))?;
        let out = dir.join(dst);
        if let Some(p) = out.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let mut o = fs::File::create(&out).map_err(|e| e.to_string())?;
        std::io::copy(&mut e, &mut o).map_err(|e| e.to_string())?;
    }
    fs::write(dir.join(".ready"), SHA256).map_err(|e| e.to_string())
}

pub fn remove(dir: &Path) -> Result<(), String> {
    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ------------------------------------------------------------ perencanaan

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scale {
    /// Kelipatan, mis. 2, 4, 8.
    pub times: Option<u32>,
    /// Sisi terpanjang tujuan dalam piksel, mis. 2048 (2K) atau 3840 (4K).
    pub long_side: Option<u32>,
}

#[derive(Debug, PartialEq)]
pub struct Plan {
    pub w: u32,
    pub h: u32,
    pub passes: u32,
}

pub fn plan(w: u32, h: u32, sc: Scale, target: Target) -> Result<Plan, String> {
    if w == 0 || h == 0 {
        return Err("gambar kosong".into());
    }
    let s = match (sc.times, sc.long_side) {
        (Some(n), _) if n >= 2 => n as f64,
        (_, Some(px)) if px > 0 => px as f64 / w.max(h) as f64,
        _ => return Err("ukuran tujuan tidak valid".into()),
    };
    if s <= 1.0001 {
        return Err("Ukuran sudah mencapai target atau lebih".into());
    }
    let (w2, h2) = (((w as f64) * s).round() as u32, ((h as f64) * s).round() as u32);
    let mp = (w2 as f64) * (h2 as f64) / 1e6;
    if mp > MAX_MP {
        return Err(format!("Hasil {} MP, melebihi batas {} MP", mp.round(), MAX_MP));
    }
    if matches!(target, Target::Webp) && w2.max(h2) > WEBP_MAX {
        return Err(format!("Melebihi batas WebP {WEBP_MAX} px, pilih PNG"));
    }
    let passes = ((s.ln() / 4f64.ln()) - 1e-9).ceil().max(1.0) as u32;
    if passes > MAX_PASSES {
        return Err("Pembesaran terlalu besar".into());
    }
    Ok(Plan { w: w2, h: h2, passes })
}

/// Menjalankan satu tahap 4x: berkas PNG masuk, berkas PNG keluar. Argumen ketiga
/// melaporkan kemajuan tahap itu (0.0..=1.0).
pub type Runner<'a> = &'a dyn Fn(&Path, &Path, &dyn Fn(f32)) -> Result<(), String>;
/// Kemajuan keseluruhan: (tahap ke-n, jumlah tahap, 0.0..=1.0 dalam tahap).
pub type Progress<'a> = &'a dyn Fn(u32, u32, f32);

/// Menjalankan seluruh tahap. `cur` selalu diperbesar 4x oleh `run`, lalu hasil akhir
/// disesuaikan ke ukuran tujuan dengan Lanczos.
pub fn run_passes(src: DynamicImage, p: &Plan, tmp: &Path, run: Runner, progress: Progress) -> Result<DynamicImage, String> {
    fs::create_dir_all(tmp).map_err(|e| e.to_string())?;
    let inp = tmp.join("in.png");
    let out = tmp.join("out.png");
    let mut cur = src;
    for pass in 0..p.passes {
        if cancelled() {
            return Err(CANCELLED.into());
        }
        progress(pass + 1, p.passes, 0.0);
        // Tahap lanjutan yang sisa faktornya < 4x: kecilkan masukan supaya 4x pas ke tujuan.
        if pass > 0 && (cur.width() as u64) * 4 > p.w as u64 {
            let iw = ((p.w as f64) / 4.0).ceil().max(1.0) as u32;
            let ih = ((p.h as f64) / 4.0).ceil().max(1.0) as u32;
            cur = cur.resize_exact(iw, ih, FilterType::Lanczos3);
        }
        cur.save_with_format(&inp, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&out);
        run(&inp, &out, &|f| progress(pass + 1, p.passes, f.clamp(0.0, 1.0)))?;
        progress(pass + 1, p.passes, 1.0);
        cur = image::open(&out).map_err(|e| format!("hasil mesin tidak terbaca: {e}"))?;
    }
    if cur.width() != p.w || cur.height() != p.h {
        cur = cur.resize_exact(p.w, p.h, FilterType::Lanczos3);
    }
    Ok(cur)
}

// ---------------------------------------------------------- satu berkas

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpOptions {
    /// "photo" atau "art".
    pub kind: String,
    pub scale: Scale,
    #[serde(flatten)]
    pub base: Options,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpResult {
    pub input: String,
    pub output: Option<String>,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub error: Option<String>,
}

fn model_name(kind: &str) -> &'static str {
    if kind == "art" {
        "realesrgan-x4plus-anime"
    } else {
        "realesrgan-x4plus"
    }
}

/// Mengambil persen dari baris seperti "42.50%".
fn parse_pct(line: &str) -> Option<f32> {
    let t = line.trim().strip_suffix('%')?;
    t.trim().parse::<f32>().ok().map(|v| (v / 100.0).clamp(0.0, 1.0))
}

/// Proses anak: tanpa jendela konsol di Windows. Membaca persen dari stderr, bisa dibatalkan,
/// dan bila GPU gagal mencoba sekali di CPU.
fn run_engine(dir: &Path, model: &str, inp: &Path, out: &Path, on_pct: &dyn Fn(f32)) -> Result<(), String> {
    let attempt = |gpu: Option<&str>| -> Result<(), String> {
        let mut c = Command::new(dir.join(EXE));
        c.arg("-i").arg(inp).arg("-o").arg(out).arg("-n").arg(model).arg("-s").arg("4").arg("-f").arg("png");
        c.arg("-m").arg(dir.join("models"));
        if let Some(g) = gpu {
            c.arg("-g").arg(g);
        }
        c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = c.spawn().map_err(|e| format!("mesin tidak bisa dijalankan: {e}"))?;
        let mut stderr = child.stderr.take().ok_or("stderr tidak tersedia")?;
        let (tx, rx) = mpsc::channel::<String>();
        let reader = std::thread::spawn(move || {
            let (mut buf, mut line) = (vec![0u8; 4096], Vec::<u8>::new());
            while let Ok(n) = stderr.read(&mut buf) {
                if n == 0 {
                    break;
                }
                for &b in &buf[..n] {
                    if b == b'\n' || b == b'\r' {
                        if !line.is_empty() {
                            let _ = tx.send(String::from_utf8_lossy(&line).into_owned());
                            line.clear();
                        }
                    } else {
                        line.push(b);
                    }
                }
            }
            if !line.is_empty() {
                let _ = tx.send(String::from_utf8_lossy(&line).into_owned());
            }
        });
        let mut tail: Vec<String> = Vec::new();
        let handle = |l: String, tail: &mut Vec<String>| match parse_pct(&l) {
            Some(p) => on_pct(p),
            None => {
                tail.push(l);
                if tail.len() > 3 {
                    tail.remove(0);
                }
            }
        };
        let status = loop {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(l) => handle(l, &mut tail),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    break child.wait().map_err(|e| e.to_string())?;
                }
            }
            if cancelled() {
                let _ = child.kill();
                let _ = child.wait();
                // Pembaca berhenti sendiri saat pipa tertutup; tidak ditunggu agar batal tidak tertahan.
                drop(reader);
                let _ = fs::remove_file(out);
                return Err(CANCELLED.into());
            }
        };
        let _ = reader.join();
        while let Ok(l) = rx.try_recv() {
            handle(l, &mut tail);
        }
        if status.success() && out.exists() {
            return Ok(());
        }
        Err(format!("mesin gagal ({status}): {}", tail.join(" | ").trim()))
    };
    match attempt(None) {
        Err(e) if e == CANCELLED => Err(e),
        Err(first) => attempt(Some("-1")).map_err(|second| if second == CANCELLED { second } else { first }),
        ok => ok,
    }
}

pub fn upscale_one(path: &str, o: &UpOptions, run: Runner, progress: Progress, tmp: &Path) -> Result<(PathBuf, u64, u64), String> {
    if cancelled() {
        return Err(CANCELLED.into());
    }
    if matches!(o.base.target, Target::Ico) {
        return Err("ICO maksimal 256 px, tidak cocok untuk upscale.".into());
    }
    let src = Path::new(path);
    let bytes_in = fs::metadata(src).map_err(|e| e.to_string())?.len();
    let img = image::open(src).map_err(|e| e.to_string())?;
    let p = plan(img.width(), img.height(), o.scale, o.base.target)?;
    // JPG/BMP tidak punya alpha; gambar tanpa alpha dikirim sebagai RGB agar lebih ringan.
    let input = if img.color().has_alpha() { DynamicImage::ImageRgba8(img.to_rgba8()) } else { DynamicImage::ImageRgb8(img.to_rgb8()) };
    let result = run_passes(input, &p, tmp, run, progress)?;
    if cancelled() {
        return Err(CANCELLED.into());
    }
    let data = convert::encode(&result, &o.base).map_err(|e| e.to_string())?;
    let dir = match o.base.out_dir.as_deref().filter(|d| !d.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => src.parent().map(Path::to_path_buf).unwrap_or_default(),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("gambar");
    let dest = convert::unique(&dir, stem, &o.base.suffix, o.base.target.ext());
    fs::write(&dest, &data).map_err(|e| e.to_string())?;
    if o.base.delete_source && dest != src {
        trash::delete(src).map_err(|e| e.to_string())?;
    }
    Ok((dest, bytes_in, data.len() as u64))
}

// ---- tauri ----

use tauri::{Emitter, Manager};

fn engine_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("upscale"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    have: bool,
    bytes: u64,
}

#[tauri::command]
pub fn upscale_engine(app: tauri::AppHandle) -> Result<EngineInfo, String> {
    Ok(EngineInfo { have: have(&engine_dir(&app)?), bytes: ZIP_BYTES })
}

#[derive(Clone, Serialize)]
struct DlProgress {
    id: &'static str,
    done: u64,
    total: u64,
}

#[derive(Clone, Serialize)]
struct WorkProgress {
    pass: u32,
    passes: u32,
    pct: f32,
}

#[tauri::command]
pub fn cancel_work(on: bool) {
    CANCEL.store(on, Ordering::Relaxed);
}

#[tauri::command]
pub async fn upscale_download(app: tauri::AppHandle) -> Result<(), String> {
    let dir = engine_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let a = app.clone();
        download(&dir, move |done, total| {
            let _ = a.emit("model-progress", DlProgress { id: "engine", done, total });
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn upscale_remove(app: tauri::AppHandle) -> Result<(), String> {
    remove(&engine_dir(&app)?)
}

#[tauri::command]
pub async fn upscale_files(app: tauri::AppHandle, paths: Vec<String>, options: UpOptions) -> Result<Vec<UpResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = engine_dir(&app)?;
        if !have(&dir) {
            return Err("mesin upscale belum diunduh".to_string());
        }
        let model = model_name(&options.kind);
        let run = |i: &Path, o: &Path, pct: &dyn Fn(f32)| run_engine(&dir, model, i, o, pct);
        let report = |pass: u32, passes: u32, pct: f32| {
            let _ = app.emit("work-progress", WorkProgress { pass, passes, pct });
        };
        let mut out = Vec::new();
        for (n, p) in paths.into_iter().enumerate() {
            let tmp = std::env::temp_dir().join(format!("pixpack-up-{}-{n}", std::process::id()));
            let r = upscale_one(&p, &options, &run, &report, &tmp);
            let _ = fs::remove_dir_all(&tmp);
            out.push(match r {
                Ok((dest, a, b)) => UpResult { input: p, output: Some(dest.to_string_lossy().into_owned()), bytes_in: a, bytes_out: b, error: None },
                Err(e) => UpResult { input: p, output: None, bytes_in: 0, bytes_out: 0, error: Some(e) },
            });
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// CANCEL adalah milik seluruh proses, jadi tes diserialkan.
    pub(super) static LOCK: Mutex<()> = Mutex::new(());
    fn guard() -> std::sync::MutexGuard<'static, ()> {
        let g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        CANCEL.store(false, Ordering::Relaxed);
        g
    }
    const NOP: &dyn Fn(u32, u32, f32) = &|_, _, _| {};

    fn sc(times: Option<u32>, long_side: Option<u32>) -> Scale {
        Scale { times, long_side }
    }

    #[test]
    fn plan_kelipatan_dan_tahap() {
        let _g = guard();
        let p = plan(512, 256, sc(Some(2), None), Target::Png).unwrap();
        assert_eq!((p.w, p.h, p.passes), (1024, 512, 1));
        assert_eq!(plan(512, 512, sc(Some(4), None), Target::Png).unwrap().passes, 1);
        assert_eq!(plan(512, 512, sc(Some(8), None), Target::Png).unwrap().passes, 2);
        let k = plan(1000, 500, sc(None, Some(3840)), Target::Png).unwrap();
        assert_eq!((k.w, k.h, k.passes), (3840, 1920, 1));
    }

    #[test]
    fn plan_menolak_yang_tidak_wajar() {
        let _g = guard();
        assert!(plan(4096, 2048, sc(None, Some(2048)), Target::Png).unwrap_err().contains("sudah"));
        assert!(plan(5000, 5000, sc(Some(8), None), Target::Png).unwrap_err().contains("MP"));
        assert!(plan(3000, 100, sc(Some(8), None), Target::Webp).unwrap_err().contains("WebP"));
        assert!(plan(3000, 100, sc(Some(8), None), Target::Png).is_ok());
        assert!(plan(10, 10, sc(None, None), Target::Png).is_err());
    }

    /// Mesin palsu: memperbesar 4x dengan Lanczos, cukup untuk menguji alur dan ukuran.
    fn fake(i: &Path, o: &Path, _p: &dyn Fn(f32)) -> Result<(), String> {
        let img = image::open(i).map_err(|e| e.to_string())?;
        img.resize_exact(img.width() * 4, img.height() * 4, FilterType::Lanczos3)
            .save_with_format(o, image::ImageFormat::Png)
            .map_err(|e| e.to_string())
    }

    fn opts(target: Target, scale: Scale, dir: &Path) -> UpOptions {
        UpOptions {
            kind: "photo".into(),
            scale,
            base: Options { target, quality: 90, max_width: None, suffix: "-up".into(), out_dir: Some(dir.to_string_lossy().into_owned()), delete_source: false },
        }
    }

    fn sample(dir: &Path, name: &str, w: u32, h: u32, alpha: bool) -> String {
        fs::create_dir_all(dir).unwrap();
        let p = dir.join(name);
        if alpha {
            image::RgbaImage::from_fn(w, h, |x, y| image::Rgba([x as u8, y as u8, 99, if x < w / 2 { 255 } else { 0 }])).save(&p).unwrap();
        } else {
            image::RgbImage::from_fn(w, h, |x, y| image::Rgb([x as u8, y as u8, 99])).save(&p).unwrap();
        }
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn ukuran_hasil_tepat_untuk_semua_pilihan() {
        let _g = guard();
        let dir = std::env::temp_dir().join("pixpack-up-test-sizes");
        let _ = fs::remove_dir_all(&dir);
        let src = sample(&dir, "a.png", 60, 40, false);
        for (scale, want) in [
            (sc(Some(2), None), (120, 80)),
            (sc(Some(4), None), (240, 160)),
            (sc(Some(8), None), (480, 320)),
            (sc(None, Some(300)), (300, 200)),
            (sc(None, Some(1000)), (1000, 667)),
        ] {
            let (out, _, _) = upscale_one(&src, &opts(Target::Png, scale, &dir), &fake, NOP, &dir.join("tmp")).unwrap();
            let r = image::open(&out).unwrap();
            assert_eq!((r.width(), r.height()), want, "{scale:?}");
        }
    }

    #[test]
    fn alpha_terjaga_dan_format_lain_jalan() {
        let _g = guard();
        let dir = std::env::temp_dir().join("pixpack-up-test-alpha");
        let _ = fs::remove_dir_all(&dir);
        let src = sample(&dir, "b.png", 32, 32, true);
        let (png, _, _) = upscale_one(&src, &opts(Target::Png, sc(Some(2), None), &dir), &fake, NOP, &dir.join("tmp")).unwrap();
        let r = image::open(&png).unwrap().to_rgba8();
        assert_eq!(r.get_pixel(4, 4)[3], 255);
        assert_eq!(r.get_pixel(60, 4)[3], 0);
        let (webp, _, _) = upscale_one(&src, &opts(Target::Webp, sc(Some(2), None), &dir), &fake, NOP, &dir.join("tmp")).unwrap();
        assert_eq!(image::open(&webp).unwrap().width(), 64);
        let (jpg, _, _) = upscale_one(&src, &opts(Target::Jpg, sc(Some(2), None), &dir), &fake, NOP, &dir.join("tmp")).unwrap();
        assert_eq!(image::open(&jpg).unwrap().height(), 64);
        assert!(upscale_one(&src, &opts(Target::Ico, sc(Some(2), None), &dir), &fake, NOP, &dir.join("tmp")).is_err());
    }

    #[test]
    fn dilewati_bila_sudah_cukup_besar_dan_mesin_gagal_dilaporkan() {
        let _g = guard();
        let dir = std::env::temp_dir().join("pixpack-up-test-err");
        let _ = fs::remove_dir_all(&dir);
        let src = sample(&dir, "c.png", 100, 100, false);
        let e = upscale_one(&src, &opts(Target::Png, sc(None, Some(50)), &dir), &fake, NOP, &dir.join("tmp")).unwrap_err();
        assert!(e.contains("sudah"));
        let boom = |_: &Path, _: &Path, _: &dyn Fn(f32)| -> Result<(), String> { Err("mesin gagal".into()) };
        assert_eq!(upscale_one(&src, &opts(Target::Png, sc(Some(2), None), &dir), &boom, NOP, &dir.join("tmp")).unwrap_err(), "mesin gagal");
    }

    #[test]
    fn nama_model() {
        let _g = guard();
        assert_eq!(model_name("art"), "realesrgan-x4plus-anime");
        assert_eq!(model_name("photo"), "realesrgan-x4plus");
    }

    #[test]
    fn persen_dari_stderr() {
        assert_eq!(parse_pct("42.50%"), Some(0.425));
        assert_eq!(parse_pct(" 100.00% "), Some(1.0));
        assert_eq!(parse_pct("[0 NVIDIA GeForce] queueC=2"), None);
    }

    #[test]
    fn kemajuan_dilaporkan_per_tahap() {
        let _g = guard();
        let dir = std::env::temp_dir().join("pixpack-up-test-prog");
        let _ = fs::remove_dir_all(&dir);
        let src = sample(&dir, "d.png", 20, 20, false);
        let seen = std::cell::RefCell::new(Vec::new());
        let report = |p: u32, n: u32, f: f32| seen.borrow_mut().push((p, n, f));
        let half = |i: &Path, o: &Path, pct: &dyn Fn(f32)| {
            pct(0.5);
            fake(i, o, pct)
        };
        upscale_one(&src, &opts(Target::Png, sc(Some(8), None), &dir), &half, &report, &dir.join("tmp")).unwrap();
        let v = seen.borrow();
        assert!(v.iter().all(|(_, n, _)| *n == 2));
        assert!(v.contains(&(1, 2, 0.5)) && v.contains(&(2, 2, 0.5)) && v.contains(&(2, 2, 1.0)));
    }

    #[test]
    fn batal_menghentikan_dan_tidak_menulis_hasil() {
        let _g = guard();
        let dir = std::env::temp_dir().join("pixpack-up-test-cancel");
        let _ = fs::remove_dir_all(&dir);
        let src = sample(&dir, "e.png", 20, 20, false);
        let cancel_midway = |i: &Path, o: &Path, pct: &dyn Fn(f32)| {
            CANCEL.store(true, Ordering::Relaxed);
            fake(i, o, pct)
        };
        let e = upscale_one(&src, &opts(Target::Png, sc(Some(4), None), &dir), &cancel_midway, NOP, &dir.join("tmp")).unwrap_err();
        assert_eq!(e, CANCELLED);
        assert!(!dir.join("e-up.png").exists());
        // batal sebelum mulai
        assert_eq!(upscale_one(&src, &opts(Target::Png, sc(Some(4), None), &dir), &fake, NOP, &dir.join("tmp")).unwrap_err(), CANCELLED);
        CANCEL.store(false, Ordering::Relaxed);
    }
}

