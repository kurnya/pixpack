//! Google Drive for desktop: deteksi drive yang terpasang dan pemasangan otomatis.
//! Pixpack tidak pernah melihat kredensial; pengguna masuk sendiri di jendela Google.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::Emitter;

const INSTALLER_URL: &str = "https://dl.google.com/drive-file-stream/GoogleDriveSetup.exe";
const LABEL: &str = "Google Drive";
const WAIT_SIGNIN: Duration = Duration::from_secs(600);
const CANCELLED: &str = "Dibatalkan";
/// Nama folder bersama di akar Drive (lokal): bukan "Drive Saya".
const SHARED: &[&str] = &["shared drives", "drive bersama", "computers", "komputer", "komputer saya"];

static CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone, Default, Debug, PartialEq)]
pub struct DriveInfo {
    pub state: &'static str, // "ready" | "missing"
    pub installed: bool,
    pub letter: Option<String>,
    pub root: Option<String>,
    pub path: Option<String>,
}

#[derive(Serialize, Clone, Default)]
struct Step {
    step: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pct: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    letter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    root: Option<String>,
}

/// Dari daftar nama folder di akar Drive, pilih folder "Drive Saya" (nama bergantung bahasa).
pub fn pick_my_drive(names: &[String]) -> Option<String> {
    names
        .iter()
        .filter(|n| !n.starts_with('.') && !n.starts_with('$'))
        .find(|n| !SHARED.contains(&n.to_lowercase().as_str()))
        .cloned()
}

#[cfg(windows)]
fn detect() -> DriveInfo {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetLogicalDrives, GetVolumeInformationW};
    let installed = installed_exe().is_some();
    let mask = unsafe { GetLogicalDrives() };
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = format!("{}:", (b'A' + i as u8) as char);
        let root = format!("{letter}\\");
        let wide: Vec<u16> = std::ffi::OsStr::new(&root).encode_wide().chain(Some(0)).collect();
        let mut name = [0u16; 261];
        let ok = unsafe {
            GetVolumeInformationW(wide.as_ptr(), name.as_mut_ptr(), name.len() as u32, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), 0)
        };
        if ok == 0 {
            continue;
        }
        let len = name.iter().position(|&c| c == 0).unwrap_or(0);
        if String::from_utf16_lossy(&name[..len]) != LABEL {
            continue;
        }
        let names: Vec<String> = std::fs::read_dir(&root)
            .map(|rd| rd.filter_map(|e| e.ok()).filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        let path = pick_my_drive(&names).map(|n| format!("{root}{n}"));
        return DriveInfo { state: "ready", installed: true, letter: Some(letter), path: path.or(Some(root.clone())), root: Some(root) };
    }
    DriveInfo { state: "missing", installed, ..Default::default() }
}

#[cfg(not(windows))]
fn detect() -> DriveInfo {
    DriveInfo { state: "missing", ..Default::default() }
}

#[cfg(windows)]
fn installed_exe() -> Option<std::path::PathBuf> {
    let pf = std::env::var_os("ProgramFiles")?;
    let base = std::path::Path::new(&pf).join("Google").join("Drive File Stream");
    let mut vers: Vec<_> = std::fs::read_dir(base).ok()?.filter_map(|e| e.ok()).map(|e| e.path().join("GoogleDriveFS.exe")).filter(|p| p.exists()).collect();
    vers.sort();
    vers.pop()
}

#[cfg(windows)]
fn ps(script: &str, file: &std::path::Path) -> Result<i32, String> {
    use std::os::windows::process::CommandExt;
    let st = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .env("PX_FILE", file)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(0x0800_0000)
        .status()
        .map_err(|e| format!("PowerShell tidak bisa dijalankan: {e}"))?;
    Ok(st.code().unwrap_or(-1))
}

#[cfg(windows)]
fn running() -> bool {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("tasklist")
        .args(["/FI", "IMAGENAME eq GoogleDriveFS.exe", "/NH"])
        .creation_flags(0x0800_0000)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains("GoogleDriveFS.exe"))
        .unwrap_or(false)
}

#[cfg(windows)]
fn download(dest: &std::path::Path, on_pct: &dyn Fn(f32)) -> Result<(), String> {
    use std::io::{Read, Write};
    let resp = ureq::get(INSTALLER_URL).call().map_err(|e| format!("gagal mengunduh: {e}"))?;
    let total = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    let mut reader = resp.into_body().into_with_config().limit(u64::MAX).reader();
    let mut f = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let (mut buf, mut done, mut last) = (vec![0u8; 256 * 1024], 0u64, Instant::now());
    loop {
        if CANCEL.load(Ordering::SeqCst) {
            return Err(CANCELLED.into());
        }
        let n = reader.read(&mut buf).map_err(|e| format!("unduhan terputus: {e}"))?;
        if n == 0 {
            break;
        }
        f.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if total > 0 && last.elapsed().as_millis() >= 120 {
            on_pct((done as f32 / total as f32 * 100.0).min(100.0));
            last = Instant::now();
        }
    }
    on_pct(100.0);
    Ok(())
}

fn emit(app: &tauri::AppHandle, s: Step) {
    let _ = app.emit("drive-step", s);
}

fn fail(app: &tauri::AppHandle, msg: impl Into<String>) -> Result<(), String> {
    let m = msg.into();
    emit(app, Step { step: "error", message: Some(m.clone()), ..Default::default() });
    Err(m)
}

#[cfg(windows)]
fn setup(app: &tauri::AppHandle) -> Result<(), String> {
    let cur = detect();
    if cur.state == "ready" {
        return ready(app, cur);
    }
    if !cur.installed {
        emit(app, Step { step: "download", pct: Some(0.0), ..Default::default() });
        let dir = std::env::temp_dir().join("pixpack-gdrive");
        let _ = std::fs::create_dir_all(&dir);
        let exe = dir.join("GoogleDriveSetup.exe");
        let a = app.clone();
        if let Err(e) = download(&exe, &move |p| emit(&a, Step { step: "download", pct: Some(p), ..Default::default() })) {
            let _ = std::fs::remove_file(&exe);
            return if e == CANCELLED { Err(e) } else { fail(app, e) };
        }
        let sig = "$s=Get-AuthenticodeSignature -LiteralPath $env:PX_FILE; if($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -like '*Google LLC*'){exit 0}else{exit 3}";
        if ps(sig, &exe)? != 0 {
            let _ = std::fs::remove_file(&exe);
            return fail(app, "Pemasang tidak lolos pemeriksaan tanda tangan Google. Unduh manual dari google.com/drive/download.");
        }
        emit(app, Step { step: "install", ..Default::default() });
        let inst = "try{$p=Start-Process -FilePath $env:PX_FILE -ArgumentList '--silent','--desktop_shortcut' -Verb RunAs -Wait -PassThru;exit $p.ExitCode}catch{exit 1223}";
        let code = ps(inst, &exe)?;
        let _ = std::fs::remove_file(&exe);
        if CANCEL.load(Ordering::SeqCst) {
            return Err(CANCELLED.into());
        }
        match code {
            0 => {}
            1223 => return fail(app, "Izin pemasangan ditolak. Coba lagi dan pilih Ya pada jendela izin Windows."),
            c => return fail(app, format!("Pemasangan gagal (kode {c}).")),
        }
    }
    emit(app, Step { step: "signin", ..Default::default() });
    if !running() {
        if let Some(p) = installed_exe() {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new(p).creation_flags(0x0800_0000 | 0x0000_0008).spawn(); // NO_WINDOW | DETACHED
        }
    }
    let t0 = Instant::now();
    loop {
        if CANCEL.load(Ordering::SeqCst) {
            return Err(CANCELLED.into());
        }
        let d = detect();
        if d.state == "ready" {
            return ready(app, d);
        }
        if t0.elapsed() > WAIT_SIGNIN {
            return fail(app, "Waktu habis menunggu login Google Drive. Coba lagi.");
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

#[cfg(not(windows))]
fn setup(app: &tauri::AppHandle) -> Result<(), String> {
    fail(app, "Pemasangan otomatis hanya tersedia di Windows.")
}

fn ready(app: &tauri::AppHandle, d: DriveInfo) -> Result<(), String> {
    emit(app, Step { step: "ready", path: d.path, letter: d.letter, root: d.root, ..Default::default() });
    Ok(())
}

#[tauri::command]
pub fn drive_status() -> DriveInfo {
    detect()
}

#[tauri::command]
pub async fn drive_setup(app: tauri::AppHandle) -> Result<(), String> {
    CANCEL.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || setup(&app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn drive_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }
    #[test]
    fn picks_localized_my_drive() {
        assert_eq!(pick_my_drive(&v(&["Drive Saya", "Drive bersama"])), Some("Drive Saya".into()));
        assert_eq!(pick_my_drive(&v(&["Shared drives", "My Drive"])), Some("My Drive".into()));
        assert_eq!(pick_my_drive(&v(&[".shortcut-targets-by-id", "$RECYCLE.BIN", "Mon Drive", "Computers"])), Some("Mon Drive".into()));
    }
    #[test]
    fn none_when_only_shared() {
        assert_eq!(pick_my_drive(&v(&["Shared drives", "Computers"])), None);
        assert_eq!(pick_my_drive(&[]), None);
    }
    #[test]
    fn step_serializes_compact() {
        let j = serde_json::to_string(&Step { step: "download", pct: Some(5.0), ..Default::default() }).unwrap();
        assert_eq!(j, r#"{"step":"download","pct":5.0}"#);
    }
}
