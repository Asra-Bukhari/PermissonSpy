// Policy versus behaviour (ML layer 2).
// The fine-tuned OPP-115 model says what each policy segment is ABOUT (data practices);
// a few plain rules read its polarity and topics, and the claims are compared with what the
// scanner observed. Every mismatch is worded as "possible", never as proof.

export const OPP_LABELS = [
  'First Party Collection/Use', 'Third Party Sharing/Collection', 'User Choice/Control',
  'User Access, Edit and Deletion', 'Data Retention', 'Data Security', 'Policy Change',
  'Do Not Track', 'International and Specific Audiences', 'Other',
];
const THIRD_PARTY = 1;

export const NO_SHARING = /\b(do|does|will|shall)\s+not\s+(sell|share|disclose|rent|trade)\b|\bnever\s+(sell|share|disclose|rent|trade)\b|\b(don't|doesn't|won't)\s+(sell|share|disclose|rent|trade)\b/i;
export const TOPICS = {
  geolocation: /\b(location|geolocation|geo-location|gps)\b/i,
  camera: /\b(camera|microphone|audio|video|photo)s?\b/i,
  microphone: /\b(camera|microphone|audio|video|photo)s?\b/i,
  notifications: /\b(notification|push)s?\b/i,
};
const TOPIC_NAME = { geolocation: 'location', camera: 'camera', microphone: 'microphone' };

export const CAP = 15;
export const M1_MIN_TRACKERS = 3;

// segments: [{text, probs: number[10]}], thresholds: number[10]
export function policyClaims(segments, thresholds) {
  const labelled = segments.map((s) => ({
    ...s,
    labels: OPP_LABELS.filter((_, i) => s.probs[i] >= thresholds[i]),
  }));
  const noSharing = labelled.filter((s) => s.probs[THIRD_PARTY] >= thresholds[THIRD_PARTY] && NO_SHARING.test(s.text));
  const mentions = Object.fromEntries(Object.entries(TOPICS).map(([p, re]) => [p, labelled.some((s) => re.test(s.text))]));
  const labelCounts = Object.fromEntries(OPP_LABELS.map((l) => [l, labelled.filter((s) => s.labels.includes(l)).length]));
  return { labelled, noSharing, mentions, labelCounts };
}

// policy: {status: 'no-link' | 'not-checked' | 'checked', url, reason, segments?}
export function policyItems(scan, policy, thresholds) {
  const items = [];
  const findings = [];
  if (policy.status === 'no-link') {
    items.push({ id: 'M3', points: 3, text: 'No privacy policy link was found on this page.', evidence: 'Page links' });
    return { items, info: { checked: false, message: 'No privacy policy link was found on this page.' } };
  }
  if (policy.status !== 'checked') {
    const why = { 'cross-site': 'it is hosted on another site', 'fetch-failed': 'it could not be downloaded', 'not-html': 'it is not a web page', 'empty': 'no readable text was found' }[policy.reason] ?? 'it could not be read';
    return { items, info: { checked: false, url: policy.url, message: `Privacy policy found but not checked: ${why}.` } };
  }

  const claims = policyClaims(policy.segments, thresholds);
  const trackers = scan.thirdParties.filter((t) => t.tracker).length;

  // M1: says it does not share, yet the page contacts several known trackers.
  if (claims.noSharing.length && trackers >= M1_MIN_TRACKERS) {
    items.push({
      id: 'M1', points: 10,
      text: `Possible mismatch: the policy says it does not share data with third parties, but the page contacts ${trackers} known tracker domains.`,
      evidence: `Policy: "${clip(claims.noSharing[0].text)}"`,
    });
  } else if (claims.noSharing.length) {
    findings.push('The policy says it does not share data with third parties; few or no known trackers were seen.');
  }

  // M2: a sensitive permission is in play but the policy never mentions it.
  for (const p of ['geolocation', 'camera', 'microphone']) {
    const inPlay = scan.permissions?.[p] === 'granted' || scan.evidence?.[p]?.requested;
    if (inPlay && !claims.mentions[p])
      items.push({
        id: `M2-${p}`, points: 5,
        text: `Possible mismatch: this page uses or asks for ${TOPIC_NAME[p]} access, but the privacy policy does not appear to mention it.`,
        evidence: 'Policy text search',
      });
  }

  findings.unshift(...items.map((i) => i.text));
  if (!findings.length) findings.push('No mismatch found between the policy and what the page did.');
  const top = Object.entries(claims.labelCounts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([l, n]) => `${l} (${n})`);
  return {
    items,
    info: {
      checked: true, url: policy.url, segments: policy.segments.length, findings,
      topics: top, noSharingClaims: claims.noSharing.length, mentions: claims.mentions,
    },
  };
}

const clip = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
