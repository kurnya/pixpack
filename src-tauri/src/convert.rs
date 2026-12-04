//! Inti konversi gambar. Semua kerja berat berjalan di Rust, paralel per file.

use fast_image_resize::{images::Image as FrImage, IntoImageView, ResizeAlg, ResizeOptions, Resizer};
use image::{DynamicImage, ImageEncoder, ImageFormat};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Debug, thiserror::Error)]
pub(crate) enum ConvertError {
    #[error("{0}")]
    Msg(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Image(#[from] image::ImageError),
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Webp,
    Jpg,
    Png,
    Bmp,
    Ico,
}

impl Target {
    pub(crate) fn ext(self) -> &'static str {
        match self {
            Target::Webp => "webp",
            Target::Jpg => "jpg",
            Target::Png => "png",
            Target::Bmp => "bmp",
            Target::Ico => "ico",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub target: Target,
    /// 1..=100. Dipakai untuk WebP dan JPG.
    pub quality: u8,
    /// Lebar maksimum piksel. Kosong berarti tidak diubah ukurannya.
    pub max_width: Option<u32>,
    /// Akhiran nama berkas hasil, mis. "-web".
    pub suffix: String,
    /// Folder tujuan. Kosong berarti di samping berkas asli.
    pub out_dir: Option<String>,
    /// Hapus berkas asli setelah konversi berhasil.
    pub delete_source: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResult {
    pub input: String,
    pub output: Option<String>,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub error: Option<String>,
}

pub(crate) fn resize(img: DynamicImage, max_w: u32) -> Result<DynamicImage, ConvertError> {
    if img.width() <= max_w {
        return Ok(img);
    }
    let h = ((img.height() as f64) * (max_w as f64) / (img.width() as f64)).round().max(1.0) as u32;
    let mut dst = FrImage::new(max_w, h, img.pixel_type().ok_or_else(|| ConvertError::Msg("format piksel tidak didukung".into()))?);
    let opts = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(fast_image_resize::FilterType::Lanczos3));
    Resizer::new()
        .resize(&img, &mut dst, &opts)
        .map_err(|e| ConvertError::Msg(e.to_string()))?;
    let (w, h) = (dst.width(), dst.height());
    let buf = dst.into_vec();
    let out = match img {
        DynamicImage::ImageRgba8(_) => image::RgbaImage::from_raw(w, h, buf).map(DynamicImage::ImageRgba8),
        DynamicImage::ImageRgb8(_) => image::RgbImage::from_raw(w, h, buf).map(DynamicImage::ImageRgb8),
        DynamicImage::ImageLuma8(_) => image::GrayImage::from_raw(w, h, buf).map(DynamicImage::ImageLuma8),
        _ => None,
    };
    out.ok_or_else(|| ConvertError::Msg("gagal menyusun ulang gambar".into()))
}

pub(crate) fn encode(img: &DynamicImage, o: &Options) -> Result<Vec<u8>, ConvertError> {
    let mut out = Vec::new();
    match o.target {
        Target::Webp => {
            let rgba = img.to_rgba8();
            let enc = webp::Encoder::from_rgba(rgba.as_raw(), rgba.width(), rgba.height());
            let mem = if o.quality >= 100 { enc.encode_lossless() } else { enc.encode(o.quality as f32) };
            out.extend_from_slice(&mem);
        }
        Target::Jpg => {
            let rgb = img.to_rgb8();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, o.quality.clamp(1, 100))
                .write_image(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)?;
        }
        Target::Png => img.write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png)?,
        Target::Bmp => img.write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Bmp)?,
        Target::Ico => {
            // ICO maksimum 256 px pada sisi terpanjang.
            let small = if img.width().max(img.height()) > 256 { img.thumbnail(256, 256) } else { img.clone() };
            small.write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Ico)?;
        }
    }
    Ok(out)
}

pub(crate) fn unique(dir: &Path, stem: &str, suffix: &str, ext: &str) -> PathBuf {
    let mut p = dir.join(format!("{stem}{suffix}.{ext}"));
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{stem}{suffix}-{n}.{ext}"));
        n += 1;
    }
    p
}

fn one(path: &str, o: &Options) -> Result<(PathBuf, u64, u64), ConvertError> {
    let src = Path::new(path);
    let bytes_in = fs::metadata(src)?.len();
    let mut img = image::open(src)?;
    if let Some(w) = o.max_width.filter(|w| *w > 0) {
        img = resize(img, w)?;
    }
    let data = encode(&img, o)?;
    let dir = match o.out_dir.as_deref().filter(|d| !d.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => src.parent().map(Path::to_path_buf).unwrap_or_default(),
    };
    fs::create_dir_all(&dir)?;
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("gambar");
    let out = unique(&dir, stem, &o.suffix, o.target.ext());
    fs::write(&out, &data)?;
    if o.delete_source && out != src {
        trash::delete(src).map_err(|e| ConvertError::Msg(e.to_string()))?;
    }
    Ok((out, bytes_in, data.len() as u64))
}

#[tauri::command]
pub async fn convert_files(paths: Vec<String>, options: Options) -> Vec<FileResult> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .par_iter()
            .map(|p| match one(p, &options) {
                Ok((out, a, b)) => FileResult {
                    input: p.clone(),
                    output: Some(out.to_string_lossy().into_owned()),
                    bytes_in: a,
                    bytes_out: b,
                    error: None,
                },
                Err(e) => FileResult { input: p.clone(), output: None, bytes_in: 0, bytes_out: 0, error: Some(e.to_string()) },
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_to_webp_roundtrip() {
        let dir = std::env::temp_dir().join("pixpack-test");
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("a.png");
        image::RgbaImage::from_fn(400, 200, |x, y| image::Rgba([x as u8, y as u8, 120, 255])).save(&src).unwrap();
        let o = Options {
            target: Target::Webp,
            quality: 80,
            max_width: Some(100),
            suffix: "-web".into(),
            out_dir: Some(dir.to_string_lossy().into_owned()),
            delete_source: false,
        };
        let (out, _, _) = one(src.to_str().unwrap(), &o).unwrap();
        let back = image::open(&out).unwrap();
        assert_eq!((back.width(), back.height()), (100, 50));
    }
}
