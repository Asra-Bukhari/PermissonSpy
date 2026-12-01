// Validation of the hook script's messages.
// They come through window.postMessage, so ANY script on the page can send or forge them.
// We therefore accept only the exact expected shape, copy only known fields, and cap the
// number kept. Permission *states* never come from these messages: they are read from the
// browser by the collector (navigator.permissions.query).

export const MAX_EVENTS = 200;
const APIS = new Set(['geolocation', 'getUserMedia', 'notifications']);
const KINDS = new Set(['request', 'result']);

export function parseHookMessage(d) {
  if (!d || typeof d !== 'object') return null;
  if (d.source !== 'permissionspy' || d.v !== 1) return null;
  if (!KINDS.has(d.kind) || !APIS.has(d.api)) return null;
  const bool = (x) => (typeof x === 'boolean' ? x : null);
  const out = {
    kind: d.kind,
    api: d.api,
    t: Number.isFinite(d.t) ? Math.max(0, Math.round(d.t)) : null,
  };
  if (d.kind === 'request') out.gesture = bool(d.gesture);
  if (d.kind === 'result') out.ok = d.ok === true;
  if (d.api === 'getUserMedia') { out.audio = d.audio === true; out.video = d.video === true; }
  return out;
}

// Re-check an already-parsed event after it crossed another message boundary.
export const revalidate = (e) => parseHookMessage({ ...e, source: 'permissionspy', v: 1 });

// Summarise raw events into per-permission evidence:
// { geolocation: { requested, withoutGesture, used }, camera: {...}, microphone: {...}, notifications: {...} }
export const PERMISSIONS = ['geolocation', 'camera', 'microphone', 'notifications'];

export function summariseEvents(events) {
  const s = Object.fromEntries(PERMISSIONS.map((p) => [p, { requested: false, withoutGesture: false, used: false }]));
  const targets = (e) => {
    if (e.api === 'geolocation') return ['geolocation'];
    if (e.api === 'notifications') return ['notifications'];
    const t = [];
    if (e.audio) t.push('microphone');
    if (e.video) t.push('camera');
    return t;
  };
  for (const e of events ?? []) {
    for (const p of targets(e)) {
      if (e.kind === 'request') {
        s[p].requested = true;
        if (e.gesture === false) s[p].withoutGesture = true;
      } else if (e.kind === 'result' && e.ok) {
        s[p].used = true;
      }
    }
  }
  return s;
}
