// Turns a parsed privacy-policy document into text segments for the policy model:
// drop script/style/nav/footer/header, keep <p> and <li> of at least 40 characters,
// de-duplicate, and cap the count to bound latency.
export function extractPolicySegments(doc, maxSegments = 80) {
  for (const el of doc.querySelectorAll('script, style, noscript, nav, footer, header, form, svg, iframe'))
    el.remove();
  const seen = new Set();
  const out = [];
  for (const el of doc.querySelectorAll('p, li')) {
    // Skip list items that only wrap other paragraphs/lists (their text is counted elsewhere).
    if (el.tagName === 'LI' && el.querySelector('p, li')) continue;
    const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (t.length < 40 || seen.has(t)) continue;
    seen.add(t);
    out.push(t.slice(0, 1200));
    if (out.length >= maxSegments) break;
  }
  return out;
}
