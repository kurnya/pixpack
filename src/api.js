// Lapisan akses disk. Di aplikasi Tauri memanggil perintah Rust.
// Di browser biasa (npm run dev tanpa Tauri) memakai disk tiruan di memori, untuk pengembangan dan uji.
const IS_TAURI = "__TAURI_INTERNALS__" in window;
let core, dialog;

export async function init() {
  if (IS_TAURI) {
    core = await import("@tauri-apps/api/core");
    dialog = await import("@tauri-apps/plugin-dialog");
  } else {
    await seedMock();
  }
}
export const isTauri = IS_TAURI;

const call = async (cmd, args) => {
  try {
    return await core.invoke(cmd, args);
  } catch (e) {
    throw new Error(typeof e === "string" ? e : (e && e.message) || String(e));
  }
};

const IMG = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "ico"];

const MODELS = [
  { id: "fast", label: "Cepat", hint: "U²-Net kecil (5 MB). Cukup untuk logo dan gambar sederhana.", bytes: 4574861 },
  { id: "bal", label: "Seimbang", hint: "U²-Net penuh (176 MB). Lebih akurat, masih ringan di RAM.", bytes: 175997641 },
  { id: "best", label: "Terbaik", hint: "IS-Net (179 MB). Tepi paling tajam, memakai sekitar 1 GB RAM.", bytes: 178648008 },
];
const mockHave = new Set();
const ENGINE_BYTES = 45474481;
const progressCbs = [];
const workCbs = [];
let mockCancel = false;
let mockDrive = false, gdCancel = false;
const driveCbs = [];

const real = {
  scan: (root) => call("scan_project", { root }),
  makeDir: (path) => call("make_dir", { path }),
  renamePath: (from, to) => call("rename_path", { from, to }),
  movePaths: (items, toDir) => call("move_paths", { items, toDir }),
  copyFiles: (srcs, toDir) => call("copy_files", { srcs, toDir }),
  relocateDir: (from, to) => call("relocate_dir", { from, to }),
  trashPaths: (paths) => call("trash_paths", { paths }),
  convert: (paths, options) => call("convert_files", { paths, options }),
  upscaleEngine: () => call("upscale_engine"),
  upscaleDownload: () => call("upscale_download"),
  upscaleRemove: () => call("upscale_remove"),
  upscaleFiles: (paths, options) => call("upscale_files", { paths, options }),
  modelsList: () => call("models_list"),
  modelDownload: (id) => call("model_download", { id }),
  modelRemove: (id) => call("model_remove", { id }),
  removeBackgrounds: (paths, options) => call("remove_backgrounds", { paths, options }),
  cancelWork: (on) => call("cancel_work", { on }),
  driveStatus: () => call("drive_status"),
  driveSetup: () => call("drive_setup"),
  driveCancel: () => call("drive_cancel"),
  onDriveStep: async (cb) => {
    const ev = await import("@tauri-apps/api/event");
    return ev.listen("drive-step", (e) => cb(e.payload));
  },
  onWork: async (cb) => {
    const ev = await import("@tauri-apps/api/event");
    return ev.listen("work-progress", (e) => cb(e.payload));
  },
  onModelProgress: async (cb) => {
    const ev = await import("@tauri-apps/api/event");
    return ev.listen("model-progress", (e) => cb(e.payload));
  },
  thumb: (path) => core.convertFileSrc(path),
  pickDir: async (start, title) => {
    const r = await dialog.open({ directory: true, defaultPath: start || undefined, title });
    return typeof r === "string" ? r : null;
  },
  pickImages: async () => {
    const r = await dialog.open({ multiple: true, filters: [{ name: "Gambar", extensions: IMG }] });
    return Array.isArray(r) ? r : r ? [r] : [];
  },
};

/* ---------- disk tiruan ---------- */
const dirs = new Set();
const files = new Map(); // path -> {size, url, blob}
const N = (p) => p.replace(/\//g, "\\").replace(/\\+$/, "");
const K = (p) => N(p).toLowerCase();
const parentOf = (p) => N(p).replace(/\\[^\\]*$/, "");
const baseOf = (p) => N(p).split("\\").pop();
const find = (m, p) => [...m.keys()].find((k) => K(k) === K(p));
const hasDir = (p) => [...dirs].some((d) => K(d) === K(p));
const addDir = (p) => {
  let cur = N(p);
  while (cur && cur.includes("\\")) {
    if (!hasDir(cur)) dirs.add(cur);
    cur = parentOf(cur);
  }
};
const uniq = (dir, name) => {
  let n = name, i = 2;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name, ex = dot > 0 ? name.slice(dot) : "";
  while (find(files, dir + "\\" + n) || hasDir(dir + "\\" + n)) n = `${stem} (${i++})${ex}`;
  return dir + "\\" + n;
};
const under = (p, root) => K(p).startsWith(K(root) + "\\");

async function sampleBlob(w, h, hue, mime = "image/png") {
  const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const x = c.getContext("2d");
  const g = x.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${hue} 55% 80%)`);
  g.addColorStop(1, `hsl(${hue + 50} 40% 45%)`);
  x.fillStyle = g;
  x.fillRect(0, 0, w, h);
  return new Promise((r) => c.toBlob(r, mime, 0.9));
}
async function putFile(path, blob) {
  files.set(path, { size: blob.size, blob, url: URL.createObjectURL(blob) });
}
async function seedMock() {
  for (const d of ["D:\\Contoh\\Toko Kopi\\sumber\\musiman", "D:\\Contoh\\Toko Kopi\\hasil", "D:\\Contoh\\Toko Kopi\\logo", "D:\\Contoh\\Kosong"]) addDir(d);
  const R = "D:\\Contoh\\Toko Kopi";
  await putFile(R + "\\sumber\\banner-biji-kopi.png", await sampleBlob(1600, 900, 22));
  await putFile(R + "\\sumber\\interior-kedai.jpg", await sampleBlob(1400, 950, 35, "image/jpeg"));
  await putFile(R + "\\sumber\\musiman\\menu-musiman.png", await sampleBlob(1000, 1000, 140));
  await putFile(R + "\\logo\\logo-kedai.png", await sampleBlob(512, 512, 250));
  window.__mockFs = { dirs, files };
}

const mock = {
  scan: async (root) => {
    if (!hasDir(root)) throw new Error(`Folder proyek tidak ditemukan: ${root}. Mungkin dipindah, atau Google Drive belum tersambung.`);
    const rel = (p) => N(p).slice(N(root).length + 1).replace(/\\/g, "/");
    const f = [...dirs].filter((d) => under(d, root)).map(rel).filter((r) => !r.split("/").some((s) => s.startsWith("."))).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const fl = [...files].filter(([p]) => under(p, root)).map(([p, v]) => ({ rel: rel(p), size: v.size }));
    return { folders: f, files: fl };
  },
  makeDir: async (p) => {
    if (hasDir(p) || find(files, p)) throw new Error("Sudah ada: " + p);
    addDir(p); dirs.add(N(p));
  },
  renamePath: async (from, to) => {
    if ((hasDir(to) || find(files, to)) && K(from) !== K(to)) throw new Error("Sudah ada: " + to);
    for (const d of [...dirs]) if (K(d) === K(from) || under(d, from)) { dirs.delete(d); dirs.add(N(to) + N(d).slice(N(from).length)); }
    for (const [p, v] of [...files]) if (K(p) === K(from) || under(p, from)) { files.delete(p); files.set(N(to) + N(p).slice(N(from).length), v); }
  },
  movePaths: async (items, toDir) => {
    if (!hasDir(toDir)) throw new Error("Folder tujuan tidak ada: " + toDir);
    const out = [];
    for (const it of items) {
      const isDir = hasDir(it);
      if (isDir && (K(toDir) === K(it) || under(toDir, it))) throw new Error("Folder tidak bisa dipindah ke dalam dirinya sendiri.");
      if (K(parentOf(it)) === K(toDir)) { out.push(it); continue; }
      const dest = uniq(N(toDir), baseOf(it));
      await mock.renamePath(it, dest);
      out.push(dest);
    }
    return out;
  },
  copyFiles: async (srcs, toDir) => {
    const out = [];
    for (const s of srcs) {
      const dest = uniq(N(toDir), baseOf(s));
      const v = files.get(s) || { blob: await sampleBlob(800, 600, 90) };
      await putFile(dest, v.blob); out.push(dest);
    }
    return out;
  },
  relocateDir: async (from, to) => {
    if (hasDir(to)) throw new Error("Sudah ada: " + to);
    addDir(parentOf(to));
    await mock.renamePath(from, to);
  },
  trashPaths: async (paths) => {
    for (const p of paths) {
      for (const d of [...dirs]) if (K(d) === K(p) || under(d, p)) dirs.delete(d);
      for (const f of [...files.keys()]) if (K(f) === K(p) || under(f, p)) files.delete(f);
    }
  },
  convert: async (paths, o) => {
    await new Promise((r) => setTimeout(r, window.__mockConvMs ?? 150));
    if (mockCancel) return paths.map((p) => ({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "Dibatalkan" }));
    const mime = { webp: "image/webp", jpg: "image/jpeg", png: "image/png" }[o.target] || "image/png";
    const out = [];
    for (const p of paths) {
      const v = files.get(p);
      if (!v) { out.push({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "Berkas tidak ditemukan" }); continue; }
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = v.url; });
      let w = img.naturalWidth, h = img.naturalHeight;
      if (o.maxWidth && w > o.maxWidth) { h = Math.round((h * o.maxWidth) / w); w = o.maxWidth; }
      const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      const blob = await new Promise((r) => c.toBlob(r, mime, o.quality / 100));
      const dir = o.outDir || parentOf(p);
      const stem = baseOf(p).replace(/\.[^.]+$/, "");
      const dest = uniq(N(dir), stem + o.suffix + "." + o.target);
      await putFile(dest, blob);
      if (o.deleteSource && K(dest) !== K(p)) files.delete(p);
      out.push({ input: p, output: dest, bytesIn: v.size, bytesOut: blob.size, error: null });
    }
    return out;
  },
  modelsList: async () => MODELS.map((m) => ({ ...m, have: mockHave.has(m.id) })),
  modelDownload: async (id) => {
    const m = MODELS.find((x) => x.id === id);
    if (!m) throw new Error("model tidak dikenal");
    if (window.__mockDlFail) throw new Error("gagal mengunduh model");
    for (let i = 1; i <= 4; i++) {
      await new Promise((r) => setTimeout(r, window.__mockDlMs ?? 40));
      progressCbs.forEach((cb) => cb({ id, done: (m.bytes * i) / 4, total: m.bytes }));
    }
    mockHave.add(id);
  },
  modelRemove: async (id) => { mockHave.delete(id); },
  onModelProgress: async (cb) => { progressCbs.push(cb); return () => {}; },
  onWork: async (cb) => { workCbs.push(cb); return () => {}; },
  driveStatus: async () => (mockDrive ? { state: "ready", letter: "G:", root: "G:\\", path: "G:\\Drive Saya" } : { state: "missing" }),
  driveCancel: async () => { gdCancel = true; },
  onDriveStep: async (cb) => { driveCbs.push(cb); return () => { const i = driveCbs.indexOf(cb); if (i >= 0) driveCbs.splice(i, 1); }; },
  driveSetup: async () => {
    gdCancel = false;
    const t = window.__mockGdMs ?? 500, emit = (e) => driveCbs.slice().forEach((cb) => cb(e)), wait = () => new Promise((r) => setTimeout(r, t));
    for (let p = 0; p <= 100; p += 20) { if (gdCancel) return; emit({ step: "download", pct: p }); await wait(); }
    if (gdCancel) return;
    emit({ step: "install" }); await wait(); await wait();
    if (window.__gdFail && !window.__gdFailed) { window.__gdFailed = true; emit({ step: "error", message: "Izin administrator ditolak, jadi pemasangan dibatalkan." }); return; }
    if (gdCancel) return;
    emit({ step: "signin" }); await wait(); await wait(); await wait();
    if (gdCancel) return;
    mockDrive = true;
    emit({ step: "ready", path: "G:\\Drive Saya", letter: "G:", root: "G:\\" });
  },
  cancelWork: async (on) => { mockCancel = !!on; },
  removeBackgrounds: async (paths, o) => {
    await new Promise((r) => setTimeout(r, window.__mockCutMs ?? 250));
    if (mockCancel) return paths.map((p) => ({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "Dibatalkan" }));
    if (!mockHave.has(o.model)) throw new Error("model belum diunduh");
    const out = [];
    for (const p of paths) {
      const v = files.get(p);
      if (!v) { out.push({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "Berkas tidak ditemukan" }); continue; }
      if (o.bg === "transparent" && (o.target === "jpg" || o.target === "bmp")) {
        out.push({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "JPG dan BMP tidak mendukung transparan." }); continue;
      }
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = v.url; });
      const w = img.naturalWidth, h = img.naturalHeight;
      const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
      const g = c.getContext("2d"); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, w, h), px = d.data, k = [px[0], px[1], px[2]];
      const hex = o.bg.startsWith("#") ? o.bg : null;
      const bgc = hex ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null;
      for (let i = 0; i < px.length; i += 4) {
        if (Math.abs(px[i] - k[0]) + Math.abs(px[i + 1] - k[1]) + Math.abs(px[i + 2] - k[2]) < 40) {
          if (bgc) { px[i] = bgc[0]; px[i + 1] = bgc[1]; px[i + 2] = bgc[2]; } else px[i + 3] = 0;
        }
      }
      g.putImageData(d, 0, 0);
      const mime = { webp: "image/webp", png: "image/png", jpg: "image/jpeg" }[o.target] || "image/png";
      const blob = await new Promise((r) => c.toBlob(r, mime, o.quality / 100));
      const dir = o.outDir || parentOf(p);
      const stem = baseOf(p).replace(/\.[^.]+$/, "");
      const dest = uniq(N(dir), stem + o.suffix + "." + o.target);
      await putFile(dest, blob);
      if (o.deleteSource && K(dest) !== K(p)) files.delete(p);
      out.push({ input: p, output: dest, bytesIn: v.size, bytesOut: blob.size, error: null });
    }
    return out;
  },
  upscaleEngine: async () => ({ have: mockHave.has("engine"), bytes: ENGINE_BYTES }),
  upscaleDownload: async () => {
    for (let i = 1; i <= 4; i++) {
      await new Promise((r) => setTimeout(r, window.__mockDlMs ?? 40));
      progressCbs.forEach((cb) => cb({ id: "engine", done: (ENGINE_BYTES * i) / 4, total: ENGINE_BYTES }));
    }
    mockHave.add("engine");
  },
  upscaleRemove: async () => { mockHave.delete("engine"); },
  upscaleFiles: async (paths, o) => {
    if (!mockHave.has("engine")) throw new Error("mesin upscale belum diunduh");
    const out = [];
    for (const p of paths) {
      const v = files.get(p);
      if (!v) { out.push({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "Berkas tidak ditemukan" }); continue; }
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = v.url; });
      const w = img.naturalWidth, h = img.naturalHeight;
      const s = o.scale.times ? o.scale.times : o.scale.longSide / Math.max(w, h);
      if (s <= 1.0001) { out.push({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "Ukuran sudah mencapai target atau lebih" }); continue; }
      const w2 = Math.round(w * s), h2 = Math.round(h * s);
      const passes = Math.max(1, Math.ceil(Math.log(s) / Math.log(4) - 1e-9)), tick = window.__mockWorkMs ?? 70;
      let stop = false;
      outer: for (let ps = 1; ps <= passes; ps++) for (let k = 0; k <= 10; k++) { if (mockCancel) { stop = true; break outer; } workCbs.forEach((cb) => cb({ pass: ps, passes, pct: k / 10 })); await new Promise((r) => setTimeout(r, tick)); }
      if (stop) { out.push({ input: p, output: null, bytesIn: 0, bytesOut: 0, error: "Dibatalkan" }); continue; }
      const c = Object.assign(document.createElement("canvas"), { width: w2, height: h2 });
      const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(img, 0, 0, w2, h2);
      const mime = { webp: "image/webp", png: "image/png", jpg: "image/jpeg" }[o.target] || "image/png";
      const blob = await new Promise((r) => c.toBlob(r, mime, o.quality / 100));
      const dir = o.outDir || parentOf(p);
      const stem = baseOf(p).replace(/\.[^.]+$/, "");
      const dest = uniq(N(dir), stem + o.suffix + "." + o.target);
      await putFile(dest, blob);
      if (o.deleteSource && K(dest) !== K(p)) files.delete(p);
      out.push({ input: p, output: dest, bytesIn: v.size, bytesOut: blob.size, error: null });
    }
    return out;
  },
  thumb: (p) => { const f = files.get(p) || files.get(find(files, p)); return f ? f.url : ""; },
  pickDir: async () => (window.__mockPick && window.__mockPick.length ? window.__mockPick.shift() : null),
  pickImages: async () => (window.__mockImages ? window.__mockImages.splice(0) : []),
};

const impl = IS_TAURI ? real : mock;
export const scan = (...a) => impl.scan(...a);
export const makeDir = (...a) => impl.makeDir(...a);
export const renamePath = (...a) => impl.renamePath(...a);
export const movePaths = (...a) => impl.movePaths(...a);
export const copyFiles = (...a) => impl.copyFiles(...a);
export const relocateDir = (...a) => impl.relocateDir(...a);
export const trashPaths = (...a) => impl.trashPaths(...a);
export const convert = (...a) => impl.convert(...a);
export const modelsList = (...a) => impl.modelsList(...a);
export const modelDownload = (...a) => impl.modelDownload(...a);
export const modelRemove = (...a) => impl.modelRemove(...a);
export const removeBackgrounds = (...a) => impl.removeBackgrounds(...a);
export const cancelWork = (...a) => impl.cancelWork(...a);
export const driveStatus = (...a) => impl.driveStatus(...a);
export const driveSetup = (...a) => impl.driveSetup(...a);
export const driveCancel = (...a) => impl.driveCancel(...a);
export const onDriveStep = (...a) => impl.onDriveStep(...a);
export const onWork = (...a) => impl.onWork(...a);
export const onModelProgress = (...a) => impl.onModelProgress(...a);
export const upscaleEngine = (...a) => impl.upscaleEngine(...a);
export const upscaleDownload = (...a) => impl.upscaleDownload(...a);
export const upscaleRemove = (...a) => impl.upscaleRemove(...a);
export const upscaleFiles = (...a) => impl.upscaleFiles(...a);
export const thumb = (...a) => impl.thumb(...a);
export const pickDir = (...a) => impl.pickDir(...a);
export const pickImages = (...a) => impl.pickImages(...a);
