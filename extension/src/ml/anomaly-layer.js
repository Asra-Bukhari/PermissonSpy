// Personal-baseline layer: reads the opt-in history from chrome.storage.local and scores
// the current page with the Isolation Forest. Off unless the user switched it on.
import { anomalyItems } from '../engine/anomaly.js';
import { pageFeatures } from '../engine/features.js';
import { getSettings, BASELINE_KEY } from '../shared/settings.js';

export async function anomalyLayer(scan) {
  const settings = await getSettings();
  if (!settings.baselineEnabled)
    return { items: [], info: { enabled: false, message: 'Personal baseline is off (Advanced → Learn my browsing baseline).' } };
  const entries = (await chrome.storage.local.get(BASELINE_KEY))[BASELINE_KEY] ?? [];
  const trackers = new Set(scan.thirdParties.filter((t) => t.tracker).map((t) => t.domain));
  const current = pageFeatures({
    thirdPartyDomains: scan.thirdParties.map((t) => t.domain),
    permissions: scan.permissions, events: scan.events, https: scan.https,
  }, (d) => trackers.has(d));
  return anomalyItems(entries, current);
}
