// Hybrid risk engine: four capped parts, so no single part can dominate and every point
// has a reason attached.
//   rules 50 | necessity (ML 1) 25 | policy (ML 2) 15 | anomaly (ML 3) 10   -> max 100
// Levels: Low 0-29, Medium 30-59, High 60-100.
import { ruleItems } from './rules.js';
import { summariseEvents } from '../shared/evidence.js';

export const CAPS = { rules: 50, necessity: 25, policy: 15, anomaly: 10 };

// Configurations used for the ablation (one setting drives every row).
export const CONFIGS = {
  C0: { label: 'Rules only', necessity: 'off', policy: false, anomaly: false },
  C1: { label: 'Rules + zero-shot necessity', necessity: 'zeroshot', policy: false, anomaly: false },
  C2: { label: 'Rules + SetFit necessity', necessity: 'setfit', policy: false, anomaly: false },
  C3: { label: 'Rules + SetFit + policy check', necessity: 'setfit', policy: true, anomaly: false },
  C4: { label: 'C3 + personal baseline', necessity: 'setfit', policy: true, anomaly: true },
};

export const levelOf = (score) => (score >= 60 ? 'High' : score >= 30 ? 'Medium' : 'Low');

// Build the engine's input from what the collector returned plus iframe events.
export function buildScan(collected, frameEvents, isTracker) {
  const events = [...(collected.events ?? []), ...(frameEvents ?? [])];
  let loopback = false;
  try { loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(collected.origin).hostname); } catch {}
  return {
    ...collected,
    loopback,
    events,
    evidence: summariseEvents(events),
    thirdParties: (collected.thirdParties ?? []).map((t) => ({ ...t, tracker: isTracker(t.domain) })),
  };
}

export function assess(scan, ml = {}) {
  const parts = { rules: ruleItems(scan), necessity: [], policy: [], anomaly: [] };
  for (const k of ['necessity', 'policy', 'anomaly'])
    for (const item of ml[k] ?? []) if (item.points > 0) parts[k].push(item);

  const partScores = Object.fromEntries(Object.entries(parts).map(([k, items]) => {
    const raw = items.reduce((a, i) => a + i.points, 0);
    return [k, { raw, capped: Math.min(CAPS[k], raw) }];
  }));
  const total = Object.values(partScores).reduce((s, p) => s + p.capped, 0);
  const score = Math.min(100, Math.round(total));
  const reasons = Object.entries(parts)
    .flatMap(([part, items]) => items.map((i) => ({ ...i, part })))
    .sort((a, b) => b.points - a.points);
  return { score, level: levelOf(score), reasons, parts: partScores };
}
