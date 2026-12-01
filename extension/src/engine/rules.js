// Rule-based signals (the C0 baseline). Each item is {id, points, text, evidence}.
// Weights are the documented starting values from the implementation guide.
//
// Wording keeps three things separate: a permission being REQUESTED (seen by our hooks),
// GRANTED (state reported by the browser) and actually USED (the call succeeded).
// A third-party connection is never described as proof of tracking.

export const WEIGHTS = { camera: 20, microphone: 20, geolocation: 15, notifications: 8 };
export const NAME = { camera: 'Camera', microphone: 'Microphone', geolocation: 'Location', notifications: 'Notification' };
export const SENSITIVE = ['camera', 'microphone', 'geolocation'];

export function ruleItems(scan) {
  const items = [];
  const add = (id, points, text, evidence) => { if (points > 0) items.push({ id, points, text, evidence }); };
  const ev = scan.evidence;

  for (const [p, w] of Object.entries(WEIGHTS)) {
    const what = NAME[p].toLowerCase();
    const e = ev[p];
    // R1: granted (full weight) or only requested on this page (half weight).
    if (scan.permissions[p] === 'granted')
      add(`R1-${p}`, w, `${NAME[p]} access is already granted to this site${e.used ? ' and was used on this page' : ''}.`, 'Browser permission state');
    else if (e.requested)
      add(`R1-${p}`, w / 2, `This page asked for ${what} access (not granted).`, 'Observed API call');
    // R2: requested with no user gesture (typically at page load).
    if (e.withoutGesture)
      add(`R2-${p}`, 10, `It asked for ${what} access without any click from you.`, 'Observed API call with no user activation');
  }

  // R3: all three sensitive device permissions granted at once.
  if (SENSITIVE.every((p) => scan.permissions[p] === 'granted'))
    add('R3', 10, 'Camera, microphone and location are all granted.', 'Browser permission state');

  const n = scan.thirdParties.length;
  const trackers = scan.thirdParties.filter((t) => t.tracker);
  add('R4a', Math.min(10, n), `Contacts ${n} third-party domain${n === 1 ? '' : 's'}. A third-party connection is not by itself proof of tracking.`, 'Resource timing entries');
  add('R4b', Math.min(15, 3 * trackers.length),
    `${trackers.length} of them ${trackers.length === 1 ? 'is' : 'are'} on the EasyPrivacy tracker list (${trackers.slice(0, 3).map((t) => t.domain).join(', ')}${trackers.length > 3 ? ', ...' : ''}).`,
    'Domain match against EasyPrivacy');

  // R5: not HTTPS. localhost counts as a secure context in browsers but is not HTTPS; we
  // do not penalise loopback addresses used for testing.
  if (!scan.https && !scan.loopback) add('R5', 10, 'The page is not served over HTTPS, so others on the network could read or change it.', 'Page URL');

  return items;
}
