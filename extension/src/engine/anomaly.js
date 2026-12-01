// Personal baseline (ML layer 3, stretch): Isolation Forest (Liu, Ting & Zhou, ICDM 2008)
// written in JavaScript because scikit-learn cannot run in the browser.
// Score near 1 = unusual, below 0.5 = normal.
import { FEATURE_NAMES, FEATURE_TEXT, toVector } from './features.js';

const EULER = 0.5772156649;
export const c = (n) => (n <= 1 ? 0 : 2 * (Math.log(n - 1) + EULER) - (2 * (n - 1)) / n);

export function rng(seed) {                             // mulberry32, small and seedable
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildTree(X, depth, limit, rand) {
  if (depth >= limit || X.length <= 1) return { size: X.length };
  // Pick a random feature that is not constant in this node, if any.
  const dims = X[0].length;
  const start = Math.floor(rand() * dims);
  for (let k = 0; k < dims; k++) {
    const q = (start + k) % dims;
    let lo = Infinity, hi = -Infinity;
    for (const x of X) { if (x[q] < lo) lo = x[q]; if (x[q] > hi) hi = x[q]; }
    if (lo === hi) continue;
    const p = lo + rand() * (hi - lo);
    return {
      q, p,
      left: buildTree(X.filter((x) => x[q] < p), depth + 1, limit, rand),
      right: buildTree(X.filter((x) => x[q] >= p), depth + 1, limit, rand),
    };
  }
  return { size: X.length };
}

function pathLength(node, x, depth = 0) {
  if (node.size !== undefined) return depth + c(node.size);
  return pathLength(x[node.q] < node.p ? node.left : node.right, x, depth + 1);
}

export function fit(X, { trees = 100, sample = 256, seed = 1 } = {}) {
  const rand = rng(seed);
  const psi = Math.min(sample, X.length);
  const limit = Math.ceil(Math.log2(Math.max(2, psi)));
  const forest = Array.from({ length: trees }, () => {
    const idx = X.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {          // shuffle, then take psi points
      const j = Math.floor(rand() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    return buildTree(idx.slice(0, psi).map((i) => X[i]), 0, limit, rand);
  });
  return { forest, psi };
}

export function score(model, x) {
  const mean = model.forest.reduce((s, t) => s + pathLength(t, x), 0) / model.forest.length;
  return 2 ** (-mean / c(model.psi));
}

export function quantile(values, q) {
  const v = [...values].sort((a, b) => a - b);
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

const median = (v) => quantile(v, 0.5);

// Which feature deviates most from the user's median, in units of median absolute deviation.
// A heuristic explanation, not a view into the forest.
export function explain(X, x) {
  let best = null;
  FEATURE_NAMES.forEach((name, j) => {
    const col = X.map((r) => r[j]);
    const med = median(col);
    const mad = median(col.map((v) => Math.abs(v - med))) || 1;
    const z = (x[j] - med) / mad;
    if (!best || Math.abs(z) > Math.abs(best.z)) best = { name, z, value: x[j], median: med };
  });
  return best;
}

export const MIN_PAGES = 50;
export const MAX_POINTS = 10;

// entries: [{hostname, f}] from storage; current: feature object for this page.
export function anomalyItems(entries, current, { seed = 1 } = {}) {
  if (entries.length < MIN_PAGES)
    return { items: [], info: { enabled: true, learning: true, pages: entries.length, message: `Learning your baseline: ${entries.length} of ${MIN_PAGES} pages.` } };
  const X = entries.map((e) => toVector(e.f));
  const model = fit(X, { trees: 100, sample: 256, seed });
  const t = quantile(X.map((x) => score(model, x)), 0.95);
  const x = toVector(current);
  const s = score(model, x);
  const info = { enabled: true, learning: false, pages: entries.length, score: round(s), threshold: round(t) };
  if (s <= t) return { items: [], info: { ...info, message: 'Typical for your browsing.' } };
  const why = explain(X, x);
  const text = `Unusual for your browsing: ${FEATURE_TEXT[why.name][why.z >= 0 ? 0 : 1]} than most sites you visit (${why.value} here, typically ${round(why.median)}).`;
  return {
    items: [{ id: 'A1', points: round(MAX_POINTS * Math.min(1, (s - t) / 0.1)), text, evidence: `Isolation Forest score ${round(s)} > threshold ${round(t)}` }],
    info: { ...info, message: text, feature: why.name },
  };
}

const round = (v) => Math.round(v * 1000) / 1000;
