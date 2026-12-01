import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTrackerMatcher } from '../src/engine/domains.js';
import { buildScan, assess, levelOf } from '../src/engine/risk.js';
import { parseHookMessage, summariseEvents } from '../src/shared/evidence.js';
import { pageFeatures, toVector } from '../src/engine/features.js';

const isTracker = makeTrackerMatcher(['google-analytics.com', 'tracker.example']);
const PROMPT = { geolocation: 'prompt', camera: 'prompt', microphone: 'prompt', notifications: 'prompt' };
const req = (api, gesture, extra = {}) => ({ kind: 'request', api, gesture, t: 1, ...extra });

const collected = (over = {}) => ({
  origin: 'https://site.example', https: true, permissions: { ...PROMPT }, events: [], thirdParties: [], ...over,
});

test('tracker matcher walks parent domains only', () => {
  assert.equal(isTracker('www.google-analytics.com'), true);
  assert.equal(isTracker('a.b.tracker.example'), true);
  assert.equal(isTracker('notgoogle-analytics.com'), false);
  assert.equal(isTracker('example'), false);
  assert.equal(makeTrackerMatcher([])('google-analytics.com'), false);
});

test('hook messages: forged or malformed shapes are rejected', () => {
  assert.equal(parseHookMessage(null), null);
  assert.equal(parseHookMessage({ source: 'other', v: 1, kind: 'request', api: 'geolocation' }), null);
  assert.equal(parseHookMessage({ source: 'permissionspy', v: 1, kind: 'request', api: 'eval' }), null);
  assert.equal(parseHookMessage({ source: 'permissionspy', v: 2, kind: 'request', api: 'geolocation' }), null);
  const ok = parseHookMessage({ source: 'permissionspy', v: 1, kind: 'request', api: 'getUserMedia', audio: 1, video: true, gesture: 'yes', extra: '<b>' });
  assert.deepEqual(ok, { kind: 'request', api: 'getUserMedia', t: null, gesture: null, audio: false, video: true });
});

test('evidence keeps requested, without-gesture and used separate', () => {
  const s = summariseEvents([
    req('getUserMedia', false, { audio: true, video: false }),
    { kind: 'result', api: 'getUserMedia', audio: true, video: false, ok: true },
    req('geolocation', true),
  ]);
  assert.deepEqual(s.microphone, { requested: true, withoutGesture: true, used: true });
  assert.deepEqual(s.camera, { requested: false, withoutGesture: false, used: false });
  assert.deepEqual(s.geolocation, { requested: true, withoutGesture: false, used: false });
});

test('calm page scores Low with nothing but one third party', () => {
  const scan = buildScan(collected({ thirdParties: [{ domain: 'cdn.example', count: 1 }] }), [], isTracker);
  const r = assess(scan);
  assert.equal(r.score, 1);
  assert.equal(r.level, 'Low');
});

test('over-permissioned page without gestures scores Medium on rules alone', () => {
  const scan = buildScan(collected({
    events: [req('geolocation', false), req('getUserMedia', false, { audio: true }), req('notifications', false)],
  }), [], isTracker);
  const r = assess(scan);
  // R1 halves: 7.5 + 10 + 4 = 21.5, R2: 30 -> 51.5, capped at 50
  assert.equal(r.parts.rules.raw, 51.5);
  assert.equal(r.score, 50);
  assert.equal(r.level, 'Medium');
});

test('deliberately bad page reaches High once ML parts add points', () => {
  const scan = buildScan(collected({
    https: false, origin: 'http://bad.example',
    permissions: { geolocation: 'granted', camera: 'granted', microphone: 'granted', notifications: 'prompt' },
    thirdParties: Array.from({ length: 12 }, (_, i) => ({ domain: `t${i}.tracker.example`, count: 1 })),
  }), [], isTracker);
  const r = assess(scan, {
    necessity: [{ id: 'N-microphone', points: 12.5, text: 'x' }, { id: 'N-camera', points: 12.5, text: 'y' }, { id: 'N-geolocation', points: 12.5, text: 'z' }],
    policy: [{ id: 'M3', points: 3, text: 'no policy' }],
  });
  assert.equal(r.parts.rules.capped, 50);
  assert.equal(r.parts.necessity.capped, 25);
  assert.equal(r.score, 78);
  assert.equal(r.level, 'High');
  assert.ok(r.reasons.every((x) => typeof x.text === 'string' && x.points > 0));
});

test('frame events from iframes count as evidence; loopback is not penalised for http', () => {
  const scan = buildScan(collected({ https: false, origin: 'http://localhost:8080' }), [req('notifications', false)], isTracker);
  const r = assess(scan);
  assert.ok(r.reasons.some((x) => x.id === 'R2-notifications'));
  assert.ok(!r.reasons.some((x) => x.id === 'R5'));
});

test('level boundaries', () => {
  assert.equal(levelOf(29), 'Low'); assert.equal(levelOf(30), 'Medium');
  assert.equal(levelOf(59), 'Medium'); assert.equal(levelOf(60), 'High');
});

test('baseline features are six numbers', () => {
  const f = pageFeatures({
    thirdPartyDomains: ['google-analytics.com', 'cdn.example'], https: true,
    permissions: { ...PROMPT, notifications: 'granted' }, events: [req('geolocation', false)],
  }, isTracker);
  assert.deepEqual(toVector(f), [2, 1, 1, 1, 1, 1]);
});
