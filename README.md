# Pixpack

Konverter gambar (WebP, JPG, PNG, BMP, ICO) dan pengelola folder proyek untuk Windows.
Stack: Tauri 2 (Rust) + React + Vite + TypeScript.

Pixpack adalah perangkat lunak open source berlisensi MIT.

## Fitur

- Konversi gambar ke WebP, JPG, PNG, BMP, dan ICO
- Pemrosesan paralel untuk batch gambar
- Pengelolaan folder proyek: scan, buat, ganti nama, pindah, dan hapus ke Recycle Bin
- Penghapusan latar secara lokal menggunakan model ONNX; gambar tidak dikirim ke server
- Upscale 2×, 4×, 8×, 2K, dan 4K dengan Real-ESRGAN di GPU

## Prasyarat (Windows)
- Rust (rustup) dengan toolchain MSVC dan Visual Studio Build Tools (beban kerja "Desktop development with C++")
- Node.js 20+
- WebView2 (sudah ada di Windows 10/11 terbaru)

## Menjalankan
```
npm install
npm run tauri dev
```

Untuk menjalankan antarmuka web tanpa Tauri:

```
npm run dev
```

## Build installer
```
npm run tauri build
```
Hasil ada di `src-tauri/target/release/bundle/`.

## Struktur
- `src/` antarmuka React
- `src-tauri/src/convert.rs` inti konversi (paralel dengan rayon)
- `src/ui.css`, `src/ui.js` UI; `src/api.js` akses disk (Rust di Tauri, disk tiruan di browser)
- `src-tauri/src/fsops.rs` scan, buat, ganti nama, pindah, hapus (Recycle Bin)
- Prototipe desain acuan: `docs/prototype.html`

## Upscale

Mode **Upscale** memperbesar gambar dengan [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (`realesrgan-ncnn-vulkan`), 2×, 4×, 8×, 2K (sisi terpanjang 2048 px), atau 4K (3840 px).

- Mesin (sekitar 43 MB) diunduh sekali dari rilis resmi v0.2.5.0 ke `%APPDATA%\app.pixpack.desktop\upscale`, diperiksa SHA-256-nya, lalu bisa dipakai tanpa internet.
- Berjalan di GPU lewat Vulkan. Jika gagal, otomatis dicoba di prosesor (jauh lebih lambat).
- Model "Foto & umum" memakai `realesrgan-x4plus`, "Logo & ilustrasi" memakai `realesrgan-x4plus-anime`. Keduanya 4×, jadi 2×, 8×, 2K, dan 4K dicapai lewat beberapa tahap dan resize Lanczos.
- Batas hasil 150 MP. Gambar yang sudah sebesar target dilewati. WebP maksimal 16383 px per sisi, ICO tidak didukung.
- Lisensi: Real-ESRGAN BSD-3-Clause, ncnn-vulkan MIT. Bobot modelnya tidak punya lisensi terpisah dan ikut rilis resmi. Pixpack hanya mengunduhnya, tidak menyertakannya.

## Kontribusi

Pull request dan issue dipersilakan. Sebelum mengirim perubahan, jalankan:

```
npm run build
```

## Lisensi

MIT. Lihat [LICENSE](LICENSE).

## Hapus latar

Mode **Hapus latar** menjalankan model AI di komputer, tanpa mengirim gambar ke mana pun.

| Model | Ukuran | Lisensi | Keterangan |
|---|---|---|---|
| Cepat (U²-Net kecil) | 5 MB | Apache-2.0 | Logo dan gambar sederhana |
| Seimbang (U²-Net) | 176 MB | Apache-2.0 | Lebih akurat |
| Terbaik (IS-Net) | 179 MB | Apache-2.0 | Tepi paling tajam, sekitar 1 GB RAM |

- Model diunduh sekali dari rilis [rembg](https://github.com/danielgatis/rembg/releases/tag/v0.0.0) ke folder data aplikasi (`%APPDATA%\app.pixpack.desktop\models`), diperiksa MD5-nya, lalu bisa dipakai tanpa internet.
- RMBG-2.0 sengaja tidak dipakai (CC BY-NC, non-komersial). BiRefNet dicoba tetapi butuh RAM lebih dari 7 GB pada 1024 px.
- Hasil transparan hanya bisa disimpan sebagai PNG, WebP, atau ICO. JPG dan BMP tidak punya kanal alpha, jadi pilih latar putih atau berwarna untuk format itu.
- Inferensi memakai crate `ort` (ONNX Runtime). Saat build pertama, `ort` mengunduh pustaka ONNX Runtime untuk Windows, jadi butuh internet.
