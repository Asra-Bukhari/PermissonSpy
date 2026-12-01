// ML layers plugged into the report pipeline (see popup/report.js).
// Each layer returns {items, info}; items feed the capped parts of the risk engine.
import { categorize } from './classifier.js';
import { labelSegments, getThresholds } from './policy-model.js';
import { necessityItems } from '../engine/necessity.js';
import { policyItems } from '../engine/policy.js';
import { getJSON } from './runtime.js';
import { anomalyLayer } from './anomaly-layer.js';

const METHOD_NAME = { zeroshot: 'zero-shot', setfit: 'SetFit' };
export const MAX_POLICY_SEGMENTS = 80;
const POLICY_CACHE_MS = 24 * 3600 * 1000;

async function necessity(scan, method) {
  const { probs, meta } = await categorize(scan, method);
  const table = await getJSON('data/expectation-table.json');
  return necessityItems(scan, probs, meta.categories, table, meta.short, METHOD_NAME[method] ?? method);
}

// Fetch (through the page's content script, same site only) and label the policy.
// Results are cached by policy URL in memory and in chrome.storage.local for a day.
const memo = new Map();
async function readPolicy(scan, ctx) {
  if (!scan.policyUrl) return { status: 'no-link' };
  const key = `policy:${scan.policyUrl}`;
  if (memo.has(key)) return memo.get(key);
  const stored = (await chrome.storage.local.get(key))[key];
  if (stored && Date.now() - stored.at < POLICY_CACHE_MS) { memo.set(key, stored.policy); return stored.policy; }

  ctx.progress?.('Reading the privacy policy…');
  const res = await chrome.tabs.sendMessage(ctx.tabId, { type: 'fetch-policy', url: scan.policyUrl, maxSegments: MAX_POLICY_SEGMENTS }, { frameId: 0 })
    .catch(() => ({ ok: false, reason: 'fetch-failed' }));
  let policy;
  if (!res?.ok) policy = { status: 'not-checked', reason: res?.reason ?? 'fetch-failed', url: scan.policyUrl };
  else if (!res.segments.length) policy = { status: 'not-checked', reason: 'empty', url: res.url };
  else {
    const t0 = performance.now();
    const probs = await labelSegments(res.segments, (i, n) => ctx.progress?.(`Reading the privacy policy… ${i} of ${n} passages`, i / n));
    policy = {
      status: 'checked', url: res.url,
      segments: res.segments.map((text, i) => ({ text, probs: probs[i].map((p) => Math.round(p * 1000) / 1000) })),
      labelMs: Math.round(performance.now() - t0),
    };
  }
  memo.set(key, policy);
  await chrome.storage.local.set({ [key]: { policy, at: Date.now() } });
  return policy;
}

async function policy(scan, ctx) {
  const p = await readPolicy(scan, ctx);
  const r = policyItems(scan, p, await getThresholds());
  r.info.labelMs = p.labelMs;
  return r;
}

export const layers = { necessity, policy, anomaly: anomalyLayer };
