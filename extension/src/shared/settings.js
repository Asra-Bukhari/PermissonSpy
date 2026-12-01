// User settings and storage keys (chrome.storage.local; never readable by web pages).
export const SETTINGS_KEY = 'settings';
export const BASELINE_KEY = 'baseline';
export const BASELINE_MAX = 500;
export const BASELINE_MIN = 50;
export const REPORT_PREFIX = 'report:';

export const DEFAULT_SETTINGS = {
  config: 'C3',            // ablation configuration used by the popup (C0..C4)
  baselineEnabled: false,  // personal baseline is opt-in
};

export async function getSettings() {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(r[SETTINGS_KEY] ?? {}) };
}

export async function saveSettings(patch) {
  const s = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: s });
  return s;
}
