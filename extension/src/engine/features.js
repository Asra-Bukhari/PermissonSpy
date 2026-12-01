// The six per-page numbers stored for the personal baseline (opt-in).
// Nothing else about the page (no URL path, no text) is stored.
import { summariseEvents, PERMISSIONS } from '../shared/evidence.js';

export const FEATURE_NAMES = [
  'thirdPartyDomains', 'trackerDomains', 'permissionsGranted',
  'permissionsRequested', 'requestsWithoutGesture', 'https',
];

export const FEATURE_TEXT = {
  thirdPartyDomains: ['more third-party domains', 'fewer third-party domains'],
  trackerDomains: ['more known trackers', 'fewer known trackers'],
  permissionsGranted: ['more granted permissions', 'fewer granted permissions'],
  permissionsRequested: ['more permission requests', 'fewer permission requests'],
  requestsWithoutGesture: ['more requests without a click', 'fewer requests without a click'],
  https: ['HTTPS', 'no HTTPS'],
};

export function pageFeatures({ thirdPartyDomains, permissions, events, https }, isTracker) {
  const ev = summariseEvents(events);
  return {
    thirdPartyDomains: thirdPartyDomains.length,
    trackerDomains: thirdPartyDomains.filter((d) => isTracker(d)).length,
    permissionsGranted: PERMISSIONS.filter((p) => permissions?.[p] === 'granted').length,
    permissionsRequested: PERMISSIONS.filter((p) => ev[p].requested).length,
    requestsWithoutGesture: PERMISSIONS.filter((p) => ev[p].withoutGesture).length,
    https: https ? 1 : 0,
  };
}

export const toVector = (f) => FEATURE_NAMES.map((k) => f[k]);
