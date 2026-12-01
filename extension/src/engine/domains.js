// Tracker matching against the EasyPrivacy-derived domain list.
// A host is a known tracker if it, or any parent domain of it, is in the set:
// a.b.example.com -> b.example.com -> example.com.
// This is a domain-level approximation of the full filter syntax (path rules ignored).

export function makeTrackerMatcher(domains) {
  const set = new Set(domains ?? []);
  return function isTracker(host) {
    if (!host || set.size === 0) return false;
    let h = String(host).toLowerCase().replace(/\.$/, '');
    while (h.includes('.')) {
      if (set.has(h)) return true;
      h = h.slice(h.indexOf('.') + 1);
    }
    return false;
  };
}
