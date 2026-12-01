// JS-vs-Python parity check for the exported int8 models.
// Runs the bundled models with transformers.js (Node backend, same ONNX files as the extension)
// and compares with the fp32 Python reference outputs written by the training scripts.
// Usage (from repo root): node ml/scripts/parity.mjs
import { createRequire, registerHooks } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

// transformers.js (Node build) imports the native image library `sharp`, which is only used for image
// inputs. Windows Smart App Control can block its DLL, so replace it with an empty module here.
const STUB = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'sharp-stub.cjs')).href; // virtual, never read from disk
registerHooks({
  resolve: (spec, ctx, next) => (spec === 'sharp' ? { url: STUB, shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === STUB
    ? { format: 'commonjs', source: 'module.exports = {};', shortCircuit: true } : next(url, ctx)),
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'extension/package.json'));
const { env, pipeline } = await import(
  'file://' + require.resolve('@huggingface/transformers').replace(/\\/g, '/'));

env.allowRemoteModels = false;
env.localModelPath = path.join(ROOT, 'extension/models') + path.sep;

const read = (p) => JSON.parse(readFileSync(path.join(ROOT, p), 'utf8'));
const softmax = (z) => { const m = Math.max(...z); const e = z.map((v) => Math.exp(v - m)); const s = e.reduce((a, b) => a + b); return e.map((v) => v / s); };
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const argmax = (v) => v.indexOf(Math.max(...v));

function compare(js, py) {
  let maxAbs = 0, agree = 0;
  js.forEach((row, i) => {
    row.forEach((v, k) => { maxAbs = Math.max(maxAbs, Math.abs(v - py[i][k])); });
    if (argmax(row) === argmax(py[i])) agree++;
  });
  return { n: js.length, maxAbsDiff: Math.round(maxAbs * 1e4) / 1e4, argmaxAgreement: `${agree}/${js.length}` };
}

async function embedder(name) {
  const p = await pipeline('feature-extraction', name, { dtype: 'q8' });
  return async (texts) => {
    const out = await p(texts, { pooling: 'mean', normalize: true });
    const d = out.dims.at(-1);
    return texts.map((_, i) => Array.from(out.data.slice(i * d, (i + 1) * d)));
  };
}

const results = {};
const cat = read('ml/results/category_reference.json');
const meta = read('extension/data/categories.json');

// SetFit
const head = read('extension/models/category-head.json');
const embCat = await embedder('category');
const setfit = (await embCat(cat.texts)).map((e) => {
  const p = softmax(head.coef.map((w, k) => dot(w, e) + head.intercept[k]));
  const out = new Array(meta.categories.length).fill(0);
  head.classes.forEach((c, k) => { out[c] = p[k]; });
  return out;
});
results.setfit = compare(setfit, cat.setfit_probs);

// Zero-shot
const T = read('extension/models/zeroshot.json').temperature;
const embBase = await embedder('minilm');
const labels = await embBase(meta.categories.map((c) => meta.zeroShotDescriptions[c]));
const zs = (await embBase(cat.texts)).map((e) => softmax(labels.map((l) => dot(e, l) / T)));
results.zeroshot = compare(zs, cat.zeroshot_probs);

// Policy (multi-label: base MiniLM embeddings + per-label logistic regression; compare per-label
// probabilities and thresholded decisions)
const pol = read('ml/results/policy_reference.json');
const ph = read('extension/models/policy-head.json');
const th = ph.thresholds;
const sig = (z) => 1 / (1 + Math.exp(-z));
const polJs = (await embBase(pol.texts)).map((e) => ph.coef.map((w, k) => sig(dot(w, e) + ph.intercept[k])));
let same = 0, total = 0;
polJs.forEach((row, i) => row.forEach((v, j) => { total++; if ((v >= th[j]) === (pol.probs[i][j] >= th[j])) same++; }));
results.policy = { ...compare(polJs, pol.probs), thresholdedDecisionsAgree: `${same}/${total}` };

results.note = 'JS: int8 ONNX via transformers.js (onnxruntime-node). Python: fp32 PyTorch. Differences include quantisation error.';
writeFileSync(path.join(ROOT, 'ml/results/parity.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
