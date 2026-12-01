// Policy segment labelling in the browser: fine-tuned MiniLM, 10 OPP-115 data-practice
// labels, multi-label (sigmoid per label, then per-label thresholds tuned on validation data).
import { getPolicyModel, getJSON } from './runtime.js';

const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const BATCH = 8;

export async function labelSegments(texts, onProgress = () => {}) {
  const { tokenizer, model } = await getPolicyModel();
  const out = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    const inputs = tokenizer(batch, { padding: true, truncation: true, max_length: 256 });
    const { logits } = await model(inputs);
    const [n, k] = logits.dims;
    for (let r = 0; r < n; r++) out.push(Array.from(logits.data.slice(r * k, (r + 1) * k), sigmoid));
    onProgress(Math.min(texts.length, i + BATCH), texts.length);
  }
  return out;
}

export async function getThresholds() {
  return (await getJSON('models/policy-thresholds.json')).thresholds;
}
