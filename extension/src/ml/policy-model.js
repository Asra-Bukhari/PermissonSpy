// Policy segment labelling in the browser (ML layer 2): each segment is embedded with the bundled
// base MiniLM (the same encoder the zero-shot classifier uses), then 10 logistic regressions, one
// per OPP-115 data-practice label, give a probability each. Per-label thresholds were tuned on
// validation policies (ml/scripts/train_policy_head.py).
import { embed, getJSON } from './runtime.js';

const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const BATCH = 8;
const head = () => getJSON('models/policy-head.json');

export async function labelSegments(texts, onProgress = () => {}) {
  const { embedder, coef, intercept } = await head();
  const out = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    for (const e of await embed(embedder, texts.slice(i, i + BATCH))) {
      out.push(coef.map((w, k) => sigmoid(w.reduce((s, v, j) => s + v * e[j], intercept[k]))));
    }
    onProgress(Math.min(texts.length, i + BATCH), texts.length);
  }
  return out;
}

export async function getThresholds() {
  return (await head()).thresholds;
}
