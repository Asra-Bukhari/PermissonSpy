// Builds the unpacked extension into extension/dist/.
// Usage: npm run build   (load extension/dist in chrome://extensions -> Load unpacked)
import { build } from 'esbuild';
import { cp, mkdir, rm, access, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const exists = (p) => access(p).then(() => true, () => false);

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

// Content scripts must be classic scripts (IIFE). The popup and worker are ES modules.
await build({
  absWorkingDir: root,
  entryPoints: {
    'src/content/hooks-main': 'src/content/hooks-main.js',
    'src/content/collector': 'src/content/collector.js',
  },
  bundle: true, format: 'iife', target: 'chrome120', outdir: dist, logLevel: 'warning',
});
await build({
  absWorkingDir: root,
  entryPoints: {
    'src/background/service-worker': 'src/background/service-worker.js',
    'src/popup/popup': 'src/popup/popup.js',
  },
  bundle: true, format: 'esm', target: 'chrome120', outdir: dist, logLevel: 'warning',
  // transformers.js references Node modules behind runtime checks; they are never loaded in the browser.
  external: ['fs', 'path', 'url', 'sharp', 'onnxruntime-node'],
});

await cp(path.join(root, 'manifest.json'), path.join(dist, 'manifest.json'));
for (const f of ['popup.html', 'popup.css'])
  await cp(path.join(root, 'src/popup', f), path.join(dist, 'src/popup', f));
await cp(path.join(root, 'data'), path.join(dist, 'data'), { recursive: true });
if (await exists(path.join(root, 'models')))
  await cp(path.join(root, 'models'), path.join(dist, 'models'), { recursive: true });

// onnxruntime-web WebAssembly files (only present once the ML layer is installed).
const ortDist = path.join(root, 'node_modules/onnxruntime-web/dist');
if (await exists(ortDist)) {
  await mkdir(path.join(dist, 'wasm'), { recursive: true });
  for (const f of await readdir(ortDist))
    // transformers.js on the WASM backend loads only the asyncify build (verified by logging
    // the popup's requests); the other variants (~27 MB each) are not shipped.
    if (/^ort-wasm-simd-threaded\.asyncify\.(wasm|mjs)$/.test(f))
      await cp(path.join(ortDist, f), path.join(dist, 'wasm', f));
}

if (!(await exists(path.join(root, 'data/trackers.json'))))
  console.warn('WARNING: data/trackers.json is missing. Run `npm run trackers` first, or tracker matching is disabled.');
console.log('Built', dist);
