// Report pipeline shared by the popup and the evaluation mode:
// collect -> merge iframe events -> mark trackers -> ML layers (per config) -> assess.
import { makeTrackerMatcher } from '../engine/domains.js';
import { buildScan, assess, CONFIGS } from '../engine/risk.js';

let trackerMatcher;
export async function getTrackerMatcher() {
  if (!trackerMatcher) {
    try {
      const res = await fetch(chrome.runtime.getURL('data/trackers.json'));
      trackerMatcher = makeTrackerMatcher((await res.json()).domains);
      trackerMatcher.available = true;
    } catch {
      trackerMatcher = makeTrackerMatcher([]);
      trackerMatcher.available = false;
    }
  }
  return trackerMatcher;
}

export class ScanError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Ask the page's top-frame collector for its evidence.
export async function collectFromTab(tabId) {
  let collected;
  try {
    collected = await chrome.tabs.sendMessage(tabId, { type: 'collect' }, { frameId: 0 });
  } catch {
    throw new ScanError('no-content-script',
      'PermissionSpy cannot see this page yet. Reload the page so the extension can watch it from the start.');
  }
  if (!collected) throw new ScanError('collect-failed', 'The page did not answer. Try reloading it.');
  const frameEvents = await chrome.runtime.sendMessage({ type: 'get-frame-events', tabId }).catch(() => []);
  const isTracker = await getTrackerMatcher();
  const scan = buildScan(collected, frameEvents, isTracker);
  scan.trackerListAvailable = isTracker.available;
  return scan;
}

// ML layers are attached here per configuration. `layers` is an object of async
// functions {necessity, policy, anomaly}; each returns {items, info}. Missing layers or
// failures degrade to rules-only for that part and are reported in `notes`.
export async function analyse(scan, configName, layers = {}, ctx = {}) {
  const config = CONFIGS[configName] ?? CONFIGS.C0;
  const ml = {}, info = {}, notes = [];
  const timings = {};
  const run = async (part, enabled, ...args) => {
    if (!enabled) return;
    if (!layers[part]) { notes.push(`${part} layer not available in this build`); return; }
    const t0 = performance.now();
    try {
      const r = await layers[part](scan, ...args, ctx);
      ml[part] = r.items ?? [];
      info[part] = r.info ?? null;
    } catch (e) {
      notes.push(`${part} layer failed: ${e.message}`);
    }
    timings[part] = Math.round(performance.now() - t0);
  };
  await run('necessity', config.necessity !== 'off', config.necessity);
  await run('policy', config.policy);
  await run('anomaly', config.anomaly);
  const result = assess(scan, ml);
  return { config: configName, configLabel: config.label, ...result, info, notes, timings };
}
