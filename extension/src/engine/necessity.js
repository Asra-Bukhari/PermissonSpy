// Necessity score (ML layer 1): does this permission fit this kind of site?
// For each permission p that the page requested or has been granted:
//   gap_p = sum_c P(c) * (2 - e[c][p]) / 2        e: Expected 2, Plausible 1, Unlikely 0
// gap is 1 when every likely category says "unlikely" and 0 when all say "expected".
// Points: 12.5 * gap_p, halved when the classifier is unsure (top probability < 0.4) or the
// page has almost no text; the part is capped at 25 by the risk engine.
import { NAME } from './rules.js';
import { PERMISSIONS } from '../shared/evidence.js';

export const POINTS_PER_PERMISSION = 12.5;
export const LOW_CONFIDENCE = 0.4;
export const MIN_TEXT_CHARS = 50;
const LEVEL_TEXT = ['rarely needed', 'sometimes needed', 'normally needed'];

// The text the classifier sees: title + description + first 500 characters of page text.
export function categoryInput(scan) {
  const parts = [scan.title, scan.description, (scan.text ?? '').slice(0, 500)]
    .map((s) => (s ?? '').trim()).filter(Boolean);
  return parts.join('. ');
}

export function rankCategories(probs, categories) {
  return categories.map((category, i) => ({ category, p: probs[i] })).sort((a, b) => b.p - a.p);
}

export function necessityItems(scan, probs, categories, table, short = {}, method = 'ML') {
  const ranked = rankCategories(probs, categories);
  const top = ranked[0];
  const textLen = categoryInput(scan).length;
  const uncertain = top.p < LOW_CONFIDENCE || textLen < MIN_TEXT_CHARS;
  const items = [];
  const perPermission = {};
  for (const p of PERMISSIONS) {
    const expected = categories.reduce((s, c, i) => s + probs[i] * (table[c]?.[p] ?? 1), 0); // 0..2
    const gap = categories.reduce((s, c, i) => s + probs[i] * (2 - (table[c]?.[p] ?? 1)) / 2, 0);
    perPermission[p] = { gap: round(gap), expected: round(expected) };
    const relevant = scan.permissions?.[p] === 'granted' || scan.evidence?.[p]?.requested;
    if (!relevant) continue;
    const points = POINTS_PER_PERMISSION * gap * (uncertain ? 0.5 : 1);
    if (points < 0.5) continue;
    const topLevel = table[top.category]?.[p] ?? 1;
    const kind = short[top.category] ?? top.category.toLowerCase();
    items.push({
      id: `N-${p}`,
      points: round(points),
      text: `This looks like ${kind} (${Math.round(top.p * 100)}% confidence). ${NAME[p]} access is ${LEVEL_TEXT[topLevel]} by this type of site.`
        + (uncertain ? ' The category is uncertain, so this counts for less.' : ''),
      evidence: `${method} category; expectation table`,
    });
  }
  return { items, info: { method, ranked, top, uncertain, textLength: textLen, perPermission } };
}

// Map an expected value (0..2) to the Expected/Plausible/Unlikely scale used by the labels.
export const expectationLevel = (x) => (x >= 1.5 ? 'Expected' : x >= 0.5 ? 'Plausible' : 'Unlikely');

const round = (x) => Math.round(x * 100) / 100;
