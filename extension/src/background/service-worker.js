// Service worker (MV3: no DOM, may be stopped at any time, so state lives in chrome.storage).
// - Keeps permission-API events reported by child frames, per tab (chrome.storage.session).
// - If the user opted in, records the personal-baseline features per page (chrome.storage.local).
// It makes no network requests.
import { makeTrackerMatcher } from '../engine/domains.js';
import { pageFeatures } from '../engine/features.js';
import { getSettings, BASELINE_KEY, BASELINE_MAX } from '../shared/settings.js';
import { revalidate, MAX_EVENTS } from '../shared/evidence.js';

const frameKey = (tabId) => `frames:${tabId}`;

// Serialise storage read-modify-write so concurrent messages do not lose updates.
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

let trackerMatcher;
async function isTracker(host) {
  if (!trackerMatcher) {
    try {
      const res = await fetch(chrome.runtime.getURL('data/trackers.json'));
      trackerMatcher = makeTrackerMatcher((await res.json()).domains);
    } catch { trackerMatcher = makeTrackerMatcher([]); }
  }
  return trackerMatcher(host);
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only our own content scripts and pages can send runtime messages, but the *content* of
  // frame events originates from page-controlled postMessage, so it is re-validated here.
  if (msg?.type === 'frame-event' && sender.tab?.id >= 0) {
    const ev = revalidate(msg.event);
    if (!ev) return false;
    serial(async () => {
      const key = frameKey(sender.tab.id);
      const list = (await chrome.storage.session.get(key))[key] ?? [];
      if (list.length < MAX_EVENTS) list.push({ ...ev, frameId: sender.frameId });
      await chrome.storage.session.set({ [key]: list });
    });
    return false;
  }

  if (msg?.type === 'get-frame-events' && Number.isInteger(msg.tabId)) {
    const key = frameKey(msg.tabId);
    chrome.storage.session.get(key).then((r) => reply(r[key] ?? []));
    return true;
  }

  if (msg?.type === 'page-summary' && sender.tab?.id >= 0 && sender.frameId === 0) {
    recordBaseline(msg, sender.tab.id).catch(() => {});
    return false;
  }
  return false;
});

async function recordBaseline(msg, tabId) {
  const settings = await getSettings();
  if (!settings.baselineEnabled) return;                       // opt-in only
  const frameEvents = (await chrome.storage.session.get(frameKey(tabId)))[frameKey(tabId)] ?? [];
  await isTracker('warm.up');                                  // load the list once
  const f = pageFeatures({
    thirdPartyDomains: (msg.thirdPartyDomains ?? []).filter((d) => typeof d === 'string').slice(0, 500),
    permissions: msg.permissions ?? {},
    events: [...(Array.isArray(msg.events) ? msg.events : []), ...frameEvents]
      .slice(0, 2 * MAX_EVENTS).map(revalidate).filter(Boolean),
    https: !!msg.https,
  }, trackerMatcher);
  const hostname = String(msg.hostname ?? '').slice(0, 253);
  await serial(async () => {
    const list = (await chrome.storage.local.get(BASELINE_KEY))[BASELINE_KEY] ?? [];
    list.push({ hostname, f, at: Date.now() });
    while (list.length > BASELINE_MAX) list.shift();          // drop oldest first
    await chrome.storage.local.set({ [BASELINE_KEY]: list });
  });
}

// Forget a tab's iframe events when it navigates or closes.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') serial(() => chrome.storage.session.remove(frameKey(tabId)));
});
chrome.tabs.onRemoved.addListener((tabId) => serial(() => chrome.storage.session.remove(frameKey(tabId))));
