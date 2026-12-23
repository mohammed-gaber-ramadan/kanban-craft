import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Built into ../dist, which the Rust server serves as static files (TC_WEB_DIR).
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "./src") },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    sourcemap: false,
    // Used by scripts/measure-bundle.mjs to compute what each route downloads.
    manifest: true,
    target: "es2022",
  },
  server: {
    // Development only: `npm run dev -w web` proxies the API to the Rust server.
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
});
