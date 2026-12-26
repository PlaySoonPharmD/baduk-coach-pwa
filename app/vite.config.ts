import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import fs from 'node:fs';
import path from 'node:path';

const ORT_FILES = [
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
];

/** Copy & serve onnxruntime-web WASM/JSEP runtime files same-origin under ./ort/ for offline PWA + WebGPU. */
function ortWasmStaticPlugin(): Plugin {
  const ortDistDir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
  let outDir = path.resolve(__dirname, 'dist');

  return {
    name: 'ort-wasm-static',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url || '').split('?')[0];
        const match = urlPath.match(/\/ort\/([^/]+)$/);
        if (match && ORT_FILES.includes(match[1])) {
          const full = path.join(ortDistDir, match[1]);
          if (fs.existsSync(full)) {
            res.setHeader(
              'Content-Type',
              match[1].endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8',
            );
            fs.createReadStream(full).pipe(res);
            return;
          }
        }
        next();
      });
    },
    closeBundle() {
      const target = path.join(outDir, 'ort');
      fs.mkdirSync(target, { recursive: true });
      for (const fname of ORT_FILES) {
        const src = path.join(ortDistDir, fname);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(target, fname));
        }
      }
    },
  };
}

// Supports both root dev and GitHub Pages subdirectory (/baduk-coach-pwa/)
export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [preact(), ortWasmStaticPlugin()],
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
