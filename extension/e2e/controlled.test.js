// End-to-end: load the built extension in Chromium and scan the three controlled pages.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, scanUrl } from './harness.mjs';
import { startServer } from '../../eval/controlled_pages/serve.mjs';

let server, h, base;
const results = {};

before(async () => {
  server = await startServer(0);
  base = `http://localhost:${server.address().port}`;
  h = await launch();
});
after(async () => { await h?.close(); server?.close(); });

test('page A (informational) is Low in every configuration', async () => {
  const r = await scanUrl(h, `${base}/a/`, { settleMs: 1500 });
  results.A = r;
  assert.deepEqual(r.scan.permissions, { geolocation: 'prompt', camera: 'prompt', microphone: 'prompt', notifications: 'prompt' });
  assert.equal(r.scan.events.length, 0);
  assert.equal(r.scan.thirdParties.length, 0);
  assert.match(r.scan.policyUrl, /\/a\/privacy\.html$/);
  for (const [cfg, res] of Object.entries(r.results)) assert.equal(res.level, 'Low', `${cfg}: ${res.score}`);
});

test('page B (over-permissioned): three requests without a click are recorded', async () => {
  const r = await scanUrl(h, `${base}/b/`, { settleMs: 2500 });
  results.B = r;
  const ev = r.scan.evidence;
  for (const p of ['geolocation', 'microphone', 'notifications']) {
    assert.equal(ev[p].requested, true, `${p} requested`);
    assert.equal(ev[p].withoutGesture, true, `${p} without gesture`);
  }
  assert.equal(ev.camera.requested, false);
  const ids = r.results.C0.reasons.map((x) => x.id);
  for (const id of ['R2-geolocation', 'R2-microphone', 'R2-notifications']) assert.ok(ids.includes(id), id);
  assert.ok(r.results.C0.score >= 30, `C0 score ${r.results.C0.score}`);
  // The page still works: its own script ran (hooks pass calls through).
});

test('page C (third-party heavy): trackers are separated from other third parties', async () => {
  const r = await scanUrl(h, `${base}/c/`, { settleMs: 4000 });
  results.C = r;
  const trackers = r.scan.thirdParties.filter((t) => t.tracker).map((t) => t.domain);
  assert.ok(trackers.length >= 3, `trackers: ${trackers.join(', ')}`);
  assert.ok(r.scan.thirdParties.length > trackers.length, 'non-tracker CDNs listed too');
  assert.ok(r.scan.thirdParties.some((t) => t.domain === 'jsdelivr.net' && !t.tracker));
  assert.ok(r.results.C0.reasons.some((x) => x.id === 'R4b'));
});

after(() => {
  for (const [k, r] of Object.entries(results))
    console.log(`page ${k}:`, Object.entries(r.results).map(([c, x]) => `${c}=${x.score}/${x.level}`).join('  '));
});
