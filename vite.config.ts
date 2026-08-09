import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Custom domain / Vercel serve at root; GitHub Pages serves under the repo
  // subpath, so the Pages build sets PAGES_BASE=/compute-credit-exchange/.
  base: process.env.PAGES_BASE || "/",
  build: {
    rollupOptions: {
      input: {
        // public pricer page (what gets circulated)
        index: resolve(__dirname, "index.html"),
        // internal demo dashboard (collar + call lifecycle)
        app: resolve(__dirname, "app.html"),
      },
    },
  },
  server: {
    port: 5173,
    open: true,
    // Ornn's public API sends no CORS header, so proxy it in dev to pull the live
    // OCPI H100 index from the browser. In prod, vercel.json carries the same rewrite.
    proxy: {
      "/ornn": {
        target: "https://api.ornnai.com",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/ornn/, ""),
      },
    },
  },
});
