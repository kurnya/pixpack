import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // Jangan pantau folder Rust: file build di target/ dikunci Windows (EBUSY).
    watch: { ignored: ["**/src-tauri/**"] },
  },
});
