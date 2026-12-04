import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "./ui.css";

// Hubungkan tombol jendela ke jendela Tauri bila berjalan di aplikasi desktop.
async function boot() {
  if ("__TAURI_INTERNALS__" in window) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    (window as unknown as { __pixpackWindow: unknown }).__pixpackWindow = getCurrentWindow();
  }
  // @ts-ignore: api.js dan ui.js adalah JS murni
  const api = await import("./api.js");
  await api.init();
  // @ts-ignore
  await import("./ui.js");
}
boot();
