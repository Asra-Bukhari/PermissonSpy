// transformers.js configuration for an MV3 extension page: local models only, bundled WASM,
// no network, no browser cache (models are already local files).
import { env, pipeline, AutoTokenizer, AutoModelForSequenceClassification } from '@huggingface/transformers';

env.allowRemoteModels = false;                       // never fetch models from the internet
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL('models/');
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('wasm/');
env.backends.onnx.wasm.numThreads = 1;               // threads would need cross-origin isolation
env.backends.onnx.wasm.proxy = false;

const cache = new Map();
const once = (key, make) => {
  if (!cache.has(key)) cache.set(key, make().catch((e) => { cache.delete(key); throw e; }));
  return cache.get(key);
};

export const loadTimings = {};
async function timed(key, fn) {
  const t0 = performance.now();
  const r = await fn();
  loadTimings[key] = Math.round(performance.now() - t0);
  return r;
}

// Sentence embedder (mean pooling, L2 normalised). name: 'minilm' (base) or 'category' (SetFit body).
export function getEmbedder(name) {
  return once(`emb:${name}`, () => timed(name, () => pipeline('feature-extraction', name, { dtype: 'q8', device: 'wasm' })));
}

export async function embed(name, texts) {
  const extractor = await getEmbedder(name);
  const out = await extractor(texts, { pooling: 'mean', normalize: true });
  const [n, d] = out.dims.length === 2 ? out.dims : [1, out.dims.at(-1)];
  return Array.from({ length: n }, (_, i) => out.data.slice(i * d, (i + 1) * d));
}

export function getPolicyModel() {
  return once('policy', () => timed('policy', async () => ({
    tokenizer: await AutoTokenizer.from_pretrained('policy'),
    model: await AutoModelForSequenceClassification.from_pretrained('policy', { dtype: 'q8', device: 'wasm' }),
  })));
}

export async function getJSON(path) {
  return once(`json:${path}`, async () => (await fetch(chrome.runtime.getURL(path))).json());
}
