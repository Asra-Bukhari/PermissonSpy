// Isolated world, document_start, all frames.
// - Receives the hook script's messages (untrusted; validated by parseHookMessage).
// - In child frames: forwards those events to the service worker, which keeps them per tab.
// - In the top frame: answers the popup's 'collect' and 'fetch-policy' requests, and (if the
//   user opted in to the personal baseline) sends a small page summary after load.
import { getDomain } from 'tldts';
import { parseHookMessage, MAX_EVENTS, PERMISSIONS } from '../shared/evidence.js';
import { extractPolicySegments } from '../shared/policy-text.js';

const isTop = window === window.top;
const events = [];

try { performance.setResourceTimingBufferSize(1000); } catch {}   // default is 250 entries

window.addEventListener('message', (e) => {
  if (e.source !== window) return;
  const ev = parseHookMessage(e.data);
  if (!ev || events.length >= MAX_EVENTS) return;
  events.push(ev);
  if (!isTop) {
    try { chrome.runtime.sendMessage({ type: 'frame-event', event: ev }); } catch {}
  }
});

const siteOf = (host) => getDomain(host, { allowPrivateDomains: true }) ?? host;

async function readPermissions() {
  const out = {};
  for (const name of PERMISSIONS) {
    try { out[name] = (await navigator.permissions.query({ name })).state; }
    catch { out[name] = 'unsupported'; }
  }
  // Cross-check for notifications (the two APIs use different names for the same state).
  try {
    if (out.notifications === 'unsupported' && window.Notification)
      out.notifications = { default: 'prompt' }[Notification.permission] ?? Notification.permission;
  } catch {}
  return out;                                    // 'granted' | 'denied' | 'prompt' | 'unsupported'
}

function thirdParties() {
  const page = siteOf(location.hostname);
  const seen = new Map();                        // registrable domain -> {count, types}
  for (const e of performance.getEntriesByType('resource')) {
    try {
      const u = new URL(e.name);
      if (!/^https?:$/.test(u.protocol)) continue;
      const d = siteOf(u.hostname);
      if (!d || d === page) continue;
      const s = seen.get(d) ?? { count: 0, types: new Set() };
      s.count++; s.types.add(e.initiatorType); seen.set(d, s);
    } catch {}
  }
  return [...seen].map(([domain, s]) => ({ domain, count: s.count, types: [...s.types] }))
    .sort((a, b) => b.count - a.count);
}

function findPolicyLink() {
  const re = /privacy|data[- ]?policy|datenschutz/i;
  const links = [...document.querySelectorAll('a[href]')];
  // Prefer links whose visible text mentions privacy; fall back to the URL.
  const a = links.find((x) => re.test(x.textContent ?? '')) ?? links.find((x) => re.test(x.getAttribute('href') ?? ''));
  try { return a ? new URL(a.getAttribute('href'), location.href).href : null; } catch { return null; }
}

function visibleText() {
  return (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000);
}

async function collect() {
  return {
    url: location.href.split('#')[0],
    origin: location.origin,
    site: siteOf(location.hostname),
    https: location.protocol === 'https:',
    permissions: await readPermissions(),
    events: [...events],
    thirdParties: thirdParties(),
    title: document.title ?? '',
    description: document.querySelector('meta[name="description" i]')?.content ?? '',
    text: visibleText(),
    lang: document.documentElement.lang || '',
    policyUrl: findPolicyLink(),
    collectedAt: new Date().toISOString(),
  };
}

// Fetch the privacy policy. Only same-site URLs, never with cookies, and only when the
// user opened the popup (the popup sends this request).
async function fetchPolicy(url, maxSegments) {
  let u;
  try { u = new URL(url, location.href); } catch { return { ok: false, reason: 'bad-url' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: 'bad-url' };
  if (siteOf(u.hostname) !== siteOf(location.hostname)) return { ok: false, reason: 'cross-site' };
  try {
    const res = await fetch(u.href, { credentials: 'omit', redirect: 'follow' });
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
    const type = res.headers.get('content-type') ?? '';
    if (!/html|text/i.test(type)) return { ok: false, reason: 'not-html' };
    const html = (await res.text()).slice(0, 2_000_000);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const segments = extractPolicySegments(doc, maxSegments);
    return { ok: true, url: res.url, segments };
  } catch (e) {
    return { ok: false, reason: 'fetch-failed' };   // includes CORS failures on other subdomains
  }
}

if (isTop) {
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'collect') { collect().then(reply, () => reply(null)); return true; }
    if (msg?.type === 'fetch-policy') { fetchPolicy(msg.url, msg.maxSegments ?? 80).then(reply); return true; }
    return false;
  });

  // Personal baseline (opt-in, checked by the service worker): send a small summary once
  // the page has settled. Only the hostname and counts are used; no URLs, no text.
  const sendSummary = async () => {
    try {
      const permissions = await readPermissions();
      chrome.runtime.sendMessage({
        type: 'page-summary',
        hostname: location.hostname,
        https: location.protocol === 'https:',
        permissions,
        events: [...events],
        thirdPartyDomains: thirdParties().map((t) => t.domain),
      });
    } catch {}
  };
  const schedule = () => setTimeout(sendSummary, 5000);
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
}
