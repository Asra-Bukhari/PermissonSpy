import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { necessityItems, categoryInput, expectationLevel } from '../src/engine/necessity.js';
import { summariseEvents } from '../src/shared/evidence.js';

const meta = JSON.parse(readFileSync(new URL('../data/categories.json', import.meta.url)));
const table = JSON.parse(readFileSync(new URL('../data/expectation-table.json', import.meta.url)));
const cats = meta.categories;
const oneHot = (name, p = 1) => cats.map((c) => (c === name ? p : (1 - p) / (cats.length - 1)));
const PROMPT = { geolocation: 'prompt', camera: 'prompt', microphone: 'prompt', notifications: 'prompt' };
const scanWith = (events, extra = {}) => ({
  title: 'Lemon drizzle cake recipe', description: 'A simple loaf cake with lemon sugar topping',
  text: 'Ingredients: butter, sugar, eggs, flour and two lemons. Bake for 45 minutes.',
  permissions: { ...PROMPT }, evidence: summariseEvents(events), ...extra,
});
const req = (api, extra = {}) => ({ kind: 'request', api, gesture: false, ...extra });

test('every category in the table has all four permissions with values 0..2', () => {
  for (const c of cats) for (const p of ['geolocation', 'camera', 'microphone', 'notifications'])
    assert.ok([0, 1, 2].includes(table[c][p]), `${c}.${p}`);
});

test('recipe blog asking for the microphone gets the full gap', () => {
  const scan = scanWith([req('getUserMedia', { audio: true })]);
  const r = necessityItems(scan, oneHot('Blogs, recipes and general information'), cats, table, meta.short);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].id, 'N-microphone');
  assert.equal(r.items[0].points, 12.5);
  assert.match(r.items[0].text, /100% confidence\). Microphone access is rarely needed/);
});

test('video-call site asking for camera and microphone gets no points', () => {
  const scan = scanWith([req('getUserMedia', { audio: true, video: true })]);
  const r = necessityItems(scan, oneHot('Video calls and messaging'), cats, table, meta.short);
  assert.equal(r.items.length, 0);
  assert.equal(r.info.perPermission.camera.gap, 0);
});

test('plausible permission gives half the gap; unasked permissions give nothing', () => {
  const scan = scanWith([req('geolocation')]);
  const r = necessityItems(scan, oneHot('Shopping'), cats, table, meta.short);
  assert.deepEqual(r.items.map((i) => [i.id, i.points]), [['N-geolocation', 6.25]]);
});

test('uncertain category halves the points and says so', () => {
  const scan = scanWith([req('getUserMedia', { audio: true })]);
  const r = necessityItems(scan, oneHot('Blogs, recipes and general information', 0.3), cats, table, meta.short);
  assert.equal(r.info.uncertain, true);
  assert.ok(r.items[0].points < 12.5 / 2 + 0.01);
  assert.match(r.items[0].text, /uncertain/);
});

test('near-empty page is uncertain even with a confident classifier', () => {
  const scan = scanWith([req('getUserMedia', { audio: true })], { title: 'Log in', description: '', text: '' });
  assert.ok(categoryInput(scan).length < 50);
  const r = necessityItems(scan, oneHot('Blogs, recipes and general information'), cats, table, meta.short);
  assert.equal(r.info.uncertain, true);
  assert.equal(r.items[0].points, 6.25);
});

test('granted-but-not-requested permissions are also judged', () => {
  const scan = scanWith([], { permissions: { ...PROMPT, camera: 'granted' } });
  const r = necessityItems(scan, oneHot('Weather'), cats, table, meta.short);
  assert.deepEqual(r.items.map((i) => i.id), ['N-camera']);
});

test('expectation level thresholds', () => {
  assert.equal(expectationLevel(2), 'Expected'); assert.equal(expectationLevel(1.5), 'Expected');
  assert.equal(expectationLevel(1), 'Plausible'); assert.equal(expectationLevel(0.4), 'Unlikely');
});
