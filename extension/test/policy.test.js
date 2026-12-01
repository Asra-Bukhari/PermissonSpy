import { test } from 'node:test';
import assert from 'node:assert/strict';
import { policyItems, NO_SHARING, OPP_LABELS } from '../src/engine/policy.js';
import { summariseEvents } from '../src/shared/evidence.js';

const TH = OPP_LABELS.map(() => 0.5);
const PROMPT = { geolocation: 'prompt', camera: 'prompt', microphone: 'prompt', notifications: 'prompt' };
// probs helper: mark the given label indices as present
const seg = (text, ...labels) => ({ text, probs: OPP_LABELS.map((_, i) => (labels.includes(i) ? 0.9 : 0.1)) });
const scan = (over = {}) => ({ permissions: { ...PROMPT }, evidence: summariseEvents([]), thirdParties: [], ...over });
const trackers = (n) => Array.from({ length: n }, (_, i) => ({ domain: `t${i}.example`, tracker: true }));

test('no-sharing regex', () => {
  for (const s of ['We do not sell or share your data', 'We will never sell your information', "We don't share personal data", 'does not disclose'])
    assert.ok(NO_SHARING.test(s), s);
  for (const s of ['We may share data with partners', 'We share information with service providers'])
    assert.ok(!NO_SHARING.test(s), s);
});

test('M3: no policy link', () => {
  const r = policyItems(scan(), { status: 'no-link' }, TH);
  assert.deepEqual(r.items.map((i) => [i.id, i.points]), [['M3', 3]]);
});

test('policy found but not readable is reported, not scored', () => {
  const r = policyItems(scan(), { status: 'not-checked', reason: 'cross-site', url: 'https://other.example/privacy' }, TH);
  assert.equal(r.items.length, 0);
  assert.match(r.info.message, /another site/);
});

test('M1 fires only with a third-party no-sharing claim AND 3+ trackers', () => {
  const policy = { status: 'checked', url: 'u', segments: [seg('We do not sell or share your personal information with third parties.', 1)] };
  assert.deepEqual(policyItems(scan({ thirdParties: trackers(3) }), policy, TH).items.map((i) => i.id), ['M1']);
  assert.equal(policyItems(scan({ thirdParties: trackers(2) }), policy, TH).items.length, 0);
  // Same sentence but the model did not label it as third-party sharing -> no claim.
  const unlabelled = { ...policy, segments: [seg(policy.segments[0].text, 0)] };
  assert.equal(policyItems(scan({ thirdParties: trackers(5) }), unlabelled, TH).items.length, 0);
});

test('a policy that says it MAY share is consistent with trackers', () => {
  const policy = { status: 'checked', url: 'u', segments: [seg('We may share information with advertising partners.', 1)] };
  assert.equal(policyItems(scan({ thirdParties: trackers(8) }), policy, TH).items.length, 0);
});

test('M2: location requested but never mentioned; mic mentioned via "audio"', () => {
  const ev = summariseEvents([
    { kind: 'request', api: 'geolocation', gesture: false },
    { kind: 'request', api: 'getUserMedia', audio: true, gesture: false },
  ]);
  const policy = { status: 'checked', url: 'u', segments: [seg('We record audio only when you use voice search.', 0)] };
  const r = policyItems(scan({ evidence: ev }), policy, TH);
  assert.deepEqual(r.items.map((i) => [i.id, i.points]), [['M2-geolocation', 5]]);
  assert.match(r.items[0].text, /^Possible mismatch/);
});
