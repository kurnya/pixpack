//! Hapus latar belakang: model ONNX dijalankan lokal lewat ONNX Runtime (crate `ort`).
//! Model tidak ikut di installer. Diunduh sekali ke folder data aplikasi saat pertama dipakai.
//!
//! Semua model di sini berlisensi Apache-2.0 dan dihosting di rilis rembg.
//! RMBG-2.0 sengaja tidak dipakai karena lisensinya non-komersial (CC BY-NC).
//! BiRefNet dicoba tetapi butuh RAM terlalu besar (>7 GB pada 1024 px) untuk laptop biasa.

use crate::convert::{self, Options, Target};
use image::{imageops, DynamicImage, GrayImage, Rgba, RgbaImage, RgbImage};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

const RELEASE: &str = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/";

pub struct Spec {
    pub id: &'static str,
    pub label: &'static str,
    pub hint: &'static str,
    pub file: &'static str,
    pub md5: &'static str,
    pub bytes: u64,
    /// Sisi persegi masukan model.
    pub input: u32,
    pub mean: [f32; 3],
    pub std: [f32; 3],
}

pub const SPECS: [Spec; 3] = [
    Spec {
        id: "fast",
        label: "Cepat",
        hint: "U²-Net kecil (5 MB). Cukup untuk logo dan gambar sederhana.",
        file: "u2netp.onnx",
        md5: "8e83ca70e441ab06c318d82300c84806",
        bytes: 4_574_861,
        input: 320,
        mean: [0.485, 0.456, 0.406],
        std: [0.229, 0.224, 0.225],
    },
    Spec {
        id: "bal",
        label: "Seimbang",
        hint: "U²-Net penuh (176 MB). Lebih akurat, masih ringan di RAM.",
        file: "u2net.onnx",
        md5: "60024c5c889badc19c04ad937298a77b",
        bytes: 175_997_641,
        input: 320,
        mean: [0.485, 0.456, 0.406],
        std: [0.229, 0.224, 0.225],
    },
    Spec {
        id: "best",
        label: "Terbaik",
        hint: "IS-Net (179 MB). Tepi paling tajam, memakai sekitar 1 GB RAM.",
        file: "isnet-general-use.onnx",
        md5: "fc16ebd8b0c10d971d3513d564d01e29",
        bytes: 178_648_008,
        input: 1024,
        mean: [0.5, 0.5, 0.5],
        std: [1.0, 1.0, 1.0],
    },
];

pub fn spec(id: &str) -> Result<&'static Spec, String> {
    SPECS.iter().find(|s| s.id == id).ok_or_else(|| format!("model tidak dikenal: {id}"))
}

pub fn model_path(dir: &Path, s: &Spec) -> PathBuf {
    dir.join(s.file)
}

pub fn have(dir: &Path, s: &Spec) -> bool {
    fs::metadata(model_path(dir, s)).map(|m| m.len() == s.bytes).unwrap_or(false)
}

// ---------------------------------------------------------------- unduh

/// Unduh model ke `dir`. `progress(selesai, total)` dipanggil berkala. Berkas ditulis ke `.part`,
/// diperiksa MD5-nya, lalu diganti nama, jadi unduhan yang terputus tidak pernah dianggap utuh.
pub fn download(dir: &Path, s: &Spec, mut progress: impl FnMut(u64, u64)) -> Result<(), String> {
    use md5::{Digest, Md5};
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let dest = model_path(dir, s);
    if have(dir, s) {
        return Ok(());
    }
    let part = dest.with_extension("part");
    let url = format!("{RELEASE}{}", s.file);
    let resp = ureq::get(&url).call().map_err(|e| format!("gagal mengunduh model: {e}"))?;
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(s.bytes);
    let mut reader = resp.into_body().into_with_config().limit(u64::MAX).reader();
    let mut file = fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Md5::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut done = 0u64;
    let mut last = std::time::Instant::now();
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
    let sum = format!("{:x}", hasher.finalize());
    if sum != s.md5 {
        let _ = fs::remove_file(&part);
        return Err("berkas model rusak (checksum tidak cocok). Coba unduh lagi.".into());
    }
    fs::rename(&part, &dest).map_err(|e| e.to_string())
}

// ------------------------------------------------- pra dan pasca proses

/// Gambar RGB -> tensor NCHW float32 sesuai cara rembg menyiapkan masukan:
/// ubah ukuran persegi (Lanczos3), bagi dengan piksel terbesar, lalu (x - mean) / std.
pub fn preprocess(rgb: &RgbImage, s: &Spec) -> Vec<f32> {
    let n = s.input;
    let small = imageops::resize(rgb, n, n, imageops::FilterType::Lanczos3);
    let max = small.as_raw().iter().copied().max().unwrap_or(1).max(1) as f32;
    let plane = (n * n) as usize;
    let mut out = vec![0f32; 3 * plane];
    for (i, px) in small.pixels().enumerate() {
        for c in 0..3 {
            out[c * plane + i] = (px[c] as f32 / max - s.mean[c]) / s.std[c];
        }
    }
    out
}

/// Keluaran model -> peta alpha ukuran asli (0..255).
pub fn postprocess(raw: &[f32], s: &Spec, w: u32, h: u32) -> Result<GrayImage, String> {
    let n = s.input;
    if raw.len() < (n * n) as usize {
        return Err("keluaran model tidak sesuai".into());
    }
    let v = &raw[..(n * n) as usize];
    let (mn, mx) = v.iter().fold((f32::MAX, f32::MIN), |(a, b), &x| (a.min(x), b.max(x)));
    let span = (mx - mn).max(1e-6);
    let bytes: Vec<u8> = v.iter().map(|x| (((x - mn) / span).clamp(0.0, 1.0) * 255.0).round() as u8).collect();
    let small = GrayImage::from_raw(n, n, bytes).ok_or("gagal menyusun peta")?;
    if (w, h) == (n, n) {
        return Ok(small);
    }
    Ok(imageops::resize(&small, w, h, imageops::FilterType::Lanczos3))
}

// ----------------------------------------------------------- komposisi

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Bg {
    Transparent,
    Solid([u8; 3]),
}

pub fn parse_bg(s: &str) -> Result<Bg, String> {
    let t = s.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("transparent") {
        return Ok(Bg::Transparent);
    }
    let h = t.trim_start_matches('#');
    let h = if h.len() == 3 { h.chars().flat_map(|c| [c, c]).collect::<String>() } else { h.to_string() };
    if h.len() != 6 {
        return Err(format!("warna latar tidak valid: {s}"));
    }
    let p = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).map_err(|_| format!("warna latar tidak valid: {s}"));
    Ok(Bg::Solid([p(0)?, p(2)?, p(4)?]))
}

/// Terapkan peta alpha ke gambar. `feather` = sigma blur tepi (0 = tajam).
pub fn compose(src: &RgbaImage, mask: &GrayImage, bg: Bg, feather: f32, crop: bool) -> RgbaImage {
    let soft;
    let m = if feather > 0.05 {
        soft = imageops::blur(mask, feather);
        &soft
    } else {
        mask
    };
    let (w, h) = src.dimensions();
    let mut out = RgbaImage::new(w, h);
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0u32, 0u32);
    for (x, y, px) in src.enumerate_pixels() {
        // alpha bawaan gambar (mis. PNG transparan) ikut dihormati.
        let a = (m.get_pixel(x, y)[0] as u32 * px[3] as u32 + 127) / 255;
        if a > 8 {
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
        }
        let o = match bg {
            Bg::Transparent => Rgba([px[0], px[1], px[2], a as u8]),
            Bg::Solid(c) => {
                let mix = |f: u8, b: u8| ((f as u32 * a + b as u32 * (255 - a) + 127) / 255) as u8;
                Rgba([mix(px[0], c[0]), mix(px[1], c[1]), mix(px[2], c[2]), 255])
            }
        };
        out.put_pixel(x, y, o);
    }
    if crop && x1 >= x0 && y1 >= y0 {
        return imageops::crop_imm(&out, x0, y0, x1 - x0 + 1, y1 - y0 + 1).to_image();
    }
    out
}

// ------------------------------------------------------------ inferensi

/// ONNX Runtime hanya boleh punya satu Environment per proses.
fn environment() -> Result<&'static ort::environment::Environment, String> {
    static ENV: std::sync::OnceLock<ort::environment::Environment> = std::sync::OnceLock::new();
    if let Some(e) = ENV.get() {
        return Ok(e);
    }
    let e = ort::init().with_name("pixpack").with_telemetry(false).build().map_err(|e| e.to_string())?;
    Ok(ENV.get_or_init(|| e))
}

pub struct Engine {
    id: String,
    session: ort::session::Session,
}

impl Engine {
    pub fn load(dir: &Path, id: &str) -> Result<Engine, String> {
        let s = spec(id)?;
        if !have(dir, s) {
            return Err(format!("model {} belum diunduh", s.label));
        }
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        let session = ort::session::Session::builder(environment()?)
            .map_err(|e| e.to_string())?
            .with_intra_threads(threads)
            .map_err(|e| e.to_string())?
            .commit_from_file(model_path(dir, s))
            .map_err(|e| format!("gagal memuat model: {e}"))?;
        Ok(Engine { id: id.to_string(), session })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn mask(&mut self, rgb: &RgbImage) -> Result<GrayImage, String> {
        let s = spec(&self.id)?;
        let data = preprocess(rgb, s);
        let n = s.input as usize;
        let input = ort::value::Tensor::from_array(([1usize, 3, n, n], data)).map_err(|e| e.to_string())?;
        let name = self.session.inputs()[0].name().to_string();
        let outputs = self
            .session
            .run(ort::inputs![name.as_str() => input])
            .map_err(|e| format!("inferensi gagal: {e}"))?;
        let (_, raw) = outputs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
        postprocess(raw, s, rgb.width(), rgb.height())
    }
}

// --------------------------------------------------------- satu berkas

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutOptions {
    pub model: String,
    /// "transparent" atau warna hex, mis. "#ffffff".
    pub bg: String,
    /// Sigma blur tepi, 0..8.
    pub feather: f32,
    /// Pangkas ke batas objek.
    pub crop: bool,
    #[serde(flatten)]
    pub base: Options,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CutResult {
    pub input: String,
    pub output: Option<String>,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub error: Option<String>,
}

pub fn cut_one(engine: &mut Engine, path: &str, o: &CutOptions) -> Result<(PathBuf, u64, u64), String> {
    let bg = parse_bg(&o.bg)?;
    if bg == Bg::Transparent && matches!(o.base.target, Target::Jpg | Target::Bmp) {
        return Err("JPG dan BMP tidak mendukung transparan. Pilih PNG, WebP, atau ICO, atau beri warna latar.".into());
    }
    let src = Path::new(path);
    let bytes_in = fs::metadata(src).map_err(|e| e.to_string())?.len();
    let img = image::open(src).map_err(|e| e.to_string())?;
    let rgba = img.to_rgba8();
    let rgb = DynamicImage::ImageRgba8(rgba.clone()).to_rgb8();
    let mask = engine.mask(&rgb)?;
    let mut out = DynamicImage::ImageRgba8(compose(&rgba, &mask, bg, o.feather.clamp(0.0, 8.0), o.crop));
    if let Some(w) = o.base.max_width.filter(|w| *w > 0) {
        out = convert::resize(out, w).map_err(|e| e.to_string())?;
    }
    let data = convert::encode(&out, &o.base).map_err(|e| e.to_string())?;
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

use std::sync::Mutex;
use tauri::{Emitter, Manager};

#[derive(Default)]
pub struct EngineState(Mutex<Option<Engine>>);

fn models_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("models"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    id: &'static str,
    label: &'static str,
    hint: &'static str,
    bytes: u64,
    have: bool,
}

#[tauri::command]
pub fn models_list(app: tauri::AppHandle) -> Result<Vec<ModelInfo>, String> {
    let dir = models_dir(&app)?;
    Ok(SPECS
        .iter()
        .map(|s| ModelInfo { id: s.id, label: s.label, hint: s.hint, bytes: s.bytes, have: have(&dir, s) })
        .collect())
}

#[derive(Clone, Serialize)]
struct Progress {
    id: String,
    done: u64,
    total: u64,
}

#[tauri::command]
pub async fn model_download(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let dir = models_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let s = spec(&id)?;
        let a = app.clone();
        let id2 = id.clone();
        download(&dir, s, move |done, total| {
            let _ = a.emit("model-progress", Progress { id: id2.clone(), done, total });
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn model_remove(app: tauri::AppHandle, state: tauri::State<'_, EngineState>, id: String) -> Result<(), String> {
    let s = spec(&id)?;
    {
        let mut g = state.0.lock().map_err(|e| e.to_string())?;
        if g.as_ref().map(|e| e.id() == id).unwrap_or(false) {
            *g = None;
        }
    }
    let p = model_path(&models_dir(&app)?, s);
    if p.exists() {
        fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn remove_backgrounds(app: tauri::AppHandle, paths: Vec<String>, options: CutOptions) -> Result<Vec<CutResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = models_dir(&app)?;
        let state = app.state::<EngineState>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let need = guard.as_ref().map(|e| e.id() != options.model).unwrap_or(true);
        if need {
            *guard = Some(Engine::load(&dir, &options.model)?);
        }
        let engine = guard.as_mut().ok_or("model belum siap")?;
        let mut out = Vec::new();
        for p in paths {
            out.push(match cut_one(engine, &p, &options) {
                Ok((dest, a, b)) => CutResult {
                    input: p,
                    output: Some(dest.to_string_lossy().into_owned()),
                    bytes_in: a,
                    bytes_out: b,
                    error: None,
                },
                Err(e) => CutResult { input: p, output: None, bytes_in: 0, bytes_out: 0, error: Some(e) },
            });
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}
