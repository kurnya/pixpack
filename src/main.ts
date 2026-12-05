import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "./ui.css";

// Hubungkan tombol jendela ke jendela Tauri bila berjalan di aplikasi desktop.
async function boot() {
  if ("__TAURI_INTERNALS__" in window) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const appWindow = getCurrentWindow();
    (window as unknown as { __pixpackWindow: unknown }).__pixpackWindow = appWindow;

    const bar = document.querySelector<HTMLElement>(".bar");
    bar?.removeAttribute("data-tauri-drag-region");
    document.querySelector("#path")?.removeAttribute("data-tauri-drag-region");
    bar?.addEventListener("mousedown", (event) => {
      const target = event.target as HTMLElement;
      if (event.button === 0 && !target.closest("#path, button, input, select, textarea")) {
        void appWindow.startDragging();
      }
    });
  }
  // @ts-ignore: api.js dan ui.js adalah JS murni
  const api = await import("./api.js");
  await api.init();
  // @ts-ignore
  await import("./ui.js");
}
boot();
