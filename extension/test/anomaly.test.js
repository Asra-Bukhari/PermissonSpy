import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fit, score, rng, anomalyItems, quantile } from '../src/engine/anomaly.js';

// Synthetic check from the implementation guide: 300 normal points, 10 planted outliers, 5 features.
function synthetic(seed = 7) {
  const r = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  const normal = Array.from({ length: 300 }, () => Array.from({ length: 5 }, () => gauss()));
  const outliers = Array.from({ length: 10 }, () => Array.from({ length: 5 }, () => (r() < 0.5 ? -1 : 1) * (4 + 2 * r())));
  return { normal, outliers };
}

test('every planted outlier scores above every normal point', () => {
  const { normal, outliers } = synthetic();
  const model = fit([...normal, ...outliers], { trees: 100, sample: 256, seed: 1 });
  const maxNormal = Math.max(...normal.map((x) => score(model, x)));
  const minOutlier = Math.min(...outliers.map((x) => score(model, x)));
  assert.ok(minOutlier > maxNormal, `min outlier ${minOutlier} <= max normal ${maxNormal}`);
});

test('fit is deterministic for a seed', () => {
  const { normal } = synthetic();
  const a = fit(normal, { seed: 3 }), b = fit(normal, { seed: 3 });
  assert.equal(score(a, normal[0]), score(b, normal[0]));
});

test('quantile interpolates', () => {
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([0, 10], 0.95), 9.5);
});

const page = (f) => ({ hostname: 'x', f });
const typical = (i) => ({
  thirdPartyDomains: 5 + (i % 7), trackerDomains: i % 3, permissionsGranted: 0,
  permissionsRequested: i % 11 === 0 ? 1 : 0, requestsWithoutGesture: 0, https: 1,
});

test('cold start: no score until 50 pages', () => {
  const r = anomalyItems(Array.from({ length: 49 }, (_, i) => page(typical(i))), typical(1));
  assert.equal(r.items.length, 0);
  assert.match(r.info.message, /49 of 50/);
});

test('an unusual combination is flagged and the reason names the most deviant feature', () => {
  const base = Array.from({ length: 120 }, (_, i) => page(typical(i)));
  assert.equal(anomalyItems(base, typical(3)).items.length, 0);
  const odd = anomalyItems(base, { ...typical(3), permissionsRequested: 1, thirdPartyDomains: 60, trackerDomains: 25 });
  assert.equal(odd.items.length, 1);
  assert.ok(odd.items[0].points > 0 && odd.items[0].points <= 10);
  assert.match(odd.items[0].text, /^Unusual for your browsing: more (known trackers|third-party domains)/);
});

test('KNOWN LIMITATION: a value beyond the baseline range on one feature scores like the baseline maximum', () => {
  // Isolation Forest splits only inside the observed range, so 60 third parties follows the same
  // path as the largest observed value (11). Documented in SECURITY_ANALYSIS.md (finding 6).
  const base = Array.from({ length: 120 }, (_, i) => page(typical(i)));
  const extreme = anomalyItems(base, { ...typical(3), thirdPartyDomains: 60, trackerDomains: 25 });
  const atMax = anomalyItems(base, { ...typical(3), thirdPartyDomains: 11, trackerDomains: 2 });
  assert.equal(extreme.info.score, atMax.info.score);
});
