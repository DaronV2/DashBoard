import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "orbit-ui",
  base: "/",
  publicDir: false,
  plugins: [react()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3000",
      "/auth": "http://127.0.0.1:3000",
      "/styles.css": "http://127.0.0.1:3000",
      "/orbit-shell.css": "http://127.0.0.1:3000",
      "/orbit-sidebar.js": "http://127.0.0.1:3000",
      "/orbit-sidebar.css": "http://127.0.0.1:3000",
      "/dot-art.png": "http://127.0.0.1:3000",
      "/icons": "http://127.0.0.1:3000",
      "/manifest.webmanifest": "http://127.0.0.1:3000",
      "/sw.js": "http://127.0.0.1:3000",
    },
  },
});
