// Playwright harness: loads the built extension (dist/) into Chromium, opens a page, and
// runs the popup's evaluation mode (all configurations on the same scan) for that tab.
// Used by the end-to-end tests and by scripts/run-scans.mjs.
import { chromium } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');

export async function launch({ headless = process.env.HEADED !== '1' } = {}) {
  const profile = await mkdtemp(path.join(tmpdir(), 'permissionspy-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',               // full Chromium ("new" headless) supports extensions
    headless,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extensionId = new URL(sw.url()).host;
  const close = async () => { await context.close(); await rm(profile, { recursive: true, force: true }).catch(() => {}); };
  return { context, sw, extensionId, close };
}

// Find the tab id of a page without the "tabs" permission: ask each tab's collector for its URL.
async function tabIdFor(sw, url) {
  return sw.evaluate(async (target) => {
    for (const t of await chrome.tabs.query({})) {
      try {
        const r = await chrome.tabs.sendMessage(t.id, { type: 'collect' }, { frameId: 0 });
        if (r && r.url === target) return t.id;
      } catch {}
    }
    return null;
  }, url);
}

export async function evaluateTab(h, page, { timeout = 180_000 } = {}) {
  const url = page.url().split('#')[0];
  const tabId = await tabIdFor(h.sw, url);
  if (tabId == null) throw new Error(`content script not found in ${url}`);
  const evalPage = await h.context.newPage();
  try {
    const t0 = Date.now();
    await evalPage.goto(`chrome-extension://${h.extensionId}/src/popup/popup.html?tab=${tabId}&eval=1`);
    await evalPage.waitForSelector('body[data-eval-done="1"]', { timeout });
    const out = await evalPage.evaluate(() => ({
      ...window.__PS_EVAL__,
      // Chrome-only, approximate (excludes most WASM memory); Task Manager gives the full figure.
      jsHeapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e5) / 10 : null,
    }));
    if (out?.error) throw new Error(out.error);
    out.wallMs = Date.now() - t0;
    return out;
  } finally {
    await evalPage.close();
  }
}

export async function scanUrl(h, url, { settleMs = 5000, timeout = 45_000 } = {}) {
  const page = await h.context.newPage();
  try {
    const resp = await page.goto(url, { waitUntil: 'load', timeout });
    await page.waitForTimeout(settleMs);           // let late scripts and permission calls run
    const out = await evaluateTab(h, page);
    out.finalUrl = page.url();
    out.httpStatus = resp?.status() ?? null;
    return out;
  } finally {
    await page.close();
  }
}
