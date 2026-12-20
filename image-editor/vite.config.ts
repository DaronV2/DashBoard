import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/image-editor/",
  plugins: [react()],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
  server: {
    host: "0.0.0.0",
    port: 4173,
    strictPort: true,
    proxy: {
      "/orbit-shell.css": "http://127.0.0.1:3000",
      "/orbit-sidebar.js": "http://127.0.0.1:3000",
      "/orbit-sidebar.css": "http://127.0.0.1:3000",
      "/auth": "http://127.0.0.1:3000",
    },
  },
  preview: {
    host: "0.0.0.0",
    port: 4173,
    strictPort: true,
  },
});
