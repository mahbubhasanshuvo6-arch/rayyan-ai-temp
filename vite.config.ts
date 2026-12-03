import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

// https://vitejs.dev/config/
export default defineConfig({
  // Relative base so the built JS/CSS resolve under the GitHub Pages
  // subpath (/rayyan-ai-temp/preview/). Without this Vite emits absolute
  // "/assets/..." paths, which 404 at the domain root and leave the app
  // completely white on a fresh load (2026-12-03).
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
});
