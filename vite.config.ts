// Vite 多窗口构建配置
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      input: {
        desktop: resolve(__dirname, "index.html"),
        drawer: resolve(__dirname, "drawer.html"),
        settings: resolve(__dirname, "settings.html"),
        capsule: resolve(__dirname, "capsule.html"),
        "command-bar": resolve(__dirname, "command-bar.html"),
      },
    },
  },
});
