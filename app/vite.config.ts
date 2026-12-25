import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// Supports both root dev and GitHub Pages subdirectory (/baduk-coach-pwa/)
export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [preact()],
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
});
