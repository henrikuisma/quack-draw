import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vite';

const WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm',
] as const;

const MIME_BY_EXT: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
};

/**
 * Serves the exact MediaPipe Vision WASM binaries bundled in node_modules during
 * development and copies them into the production bundle so CV initialization
 * does not depend on third-party CDN availability or version drift.
 */
function mediapipeWasmPlugin(): Plugin {
  const sourceDir = resolve(process.cwd(), 'node_modules/@mediapipe/tasks-vision/wasm');
  let outDir = resolve(process.cwd(), 'dist');
  let shouldCopyOnBundle = false;

  return {
    name: 'mediapipe-vision-wasm',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      shouldCopyOnBundle = config.command === 'build' && !process.env.VITEST;
    },
    configureServer(server) {
      server.middlewares.use('/mediapipe-wasm', (req, res, next) => {
        const cleanPath = (req.url ?? '').split('?')[0]?.replace(/^\/+/, '') ?? '';
        if (!WASM_FILES.includes(cleanPath as (typeof WASM_FILES)[number])) {
          next();
          return;
        }
        const filePath = resolve(sourceDir, cleanPath);
        if (!existsSync(filePath)) {
          next();
          return;
        }
        res.setHeader('Content-Type', MIME_BY_EXT[extname(cleanPath)] ?? 'application/octet-stream');
        res.end(readFileSync(filePath));
      });
    },
    closeBundle() {
      if (!shouldCopyOnBundle) {
        return;
      }
      const targetDir = resolve(outDir, 'mediapipe-wasm');
      mkdirSync(targetDir, { recursive: true });
      for (const file of WASM_FILES) {
        const src = resolve(sourceDir, file);
        if (existsSync(src)) {
          copyFileSync(src, resolve(targetDir, file));
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [mediapipeWasmPlugin()],
  server: {
    port: 5173,
    open: false,
  },
});
