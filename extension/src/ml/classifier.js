// Page-category classifier in the browser.
//   zeroshot: cosine similarity between the page and one-line category descriptions (base MiniLM)
//   setfit:   fine-tuned MiniLM body + logistic-regression head exported as JSON
import { embed, getJSON } from './runtime.js';
import { categoryInput } from '../engine/necessity.js';

export const softmax = (z) => {
  const m = Math.max(...z);
  const e = z.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
};
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

let labelEmb;
async function zeroShot(text, meta) {
  const cfg = await getJSON('models/zeroshot.json');
  if (!labelEmb) labelEmb = await embed('minilm', meta.categories.map((c) => meta.zeroShotDescriptions[c]));
  const [e] = await embed('minilm', [text]);
  return softmax(labelEmb.map((l) => dot(e, l) / cfg.temperature));
}

async function setFit(text, meta) {
  const head = await getJSON('models/category-head.json');
  const [e] = await embed('category', [text]);
  const logits = head.coef.map((w, k) => dot(w, e) + head.intercept[k]);
  const p = softmax(logits);
  // Re-order to the categories.json order (head.classes holds category indices).
  const out = new Array(meta.categories.length).fill(0);
  head.classes.forEach((c, k) => { out[c] = p[k]; });
  return out;
}

export async function categorize(scan, method) {
  const meta = await getJSON('data/categories.json');
  const text = categoryInput(scan) || '(empty page)';
  const probs = method === 'zeroshot' ? await zeroShot(text, meta) : await setFit(text, meta);
  return { probs, meta };
}
