// Popup controller. All page-derived strings are rendered with textContent (never
// innerHTML): titles, domains and policy text are attacker-controlled.
import { collectFromTab, analyse, ScanError } from './report.js';
import { CONFIGS } from '../engine/risk.js';
import { NAME } from '../engine/rules.js';
import { PERMISSIONS } from '../shared/evidence.js';
import {
  getSettings, saveSettings, BASELINE_KEY, BASELINE_MIN, REPORT_PREFIX,
} from '../shared/settings.js';
import { layers } from '../ml/layers.js';
import { loadTimings } from '../ml/runtime.js';

const $ = (id) => document.getElementById(id);
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const pct = (x) => `${Math.round(x * 100)}%`;

const params = new URLSearchParams(location.search);
const EVAL = params.get('eval') === '1';
if (params.has('tab')) document.body.classList.add('page');

function setStatus(text, isError = false) {
  const s = $('status');
  s.hidden = !text; s.textContent = text ?? ''; s.classList.toggle('error', isError);
}

async function getTargetTab() {
  if (params.has('tab')) return chrome.tabs.get(Number(params.get('tab')));
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// ---------- rendering ----------
const STATE_TEXT = { granted: 'Allowed', denied: 'Blocked', prompt: 'Ask (default)', unsupported: 'Unknown' };

function renderPermissions(scan) {
  const body = $('perms'); body.replaceChildren();
  for (const p of PERMISSIONS) {
    const state = scan.permissions?.[p] ?? 'unsupported';
    const e = scan.evidence[p];
    const onPage = e.used ? 'Used' : e.withoutGesture ? 'Asked without a click' : e.requested ? 'Asked after a click' : 'Not asked';
    body.append(h('tr', {},
      h('td', { text: NAME[p] }),
      h('td', { class: `state-${state}`, text: STATE_TEXT[state] ?? state }),
      h('td', { class: e.withoutGesture ? 'warn' : '', text: onPage })));
  }
  $('perm-card').hidden = false;
}

function renderThirdParties(scan) {
  const list = [...scan.thirdParties].sort((a, b) => (b.tracker - a.tracker) || (b.count - a.count));
  const trackers = list.filter((t) => t.tracker).length;
  $('tp-count').textContent = `(${list.length}${trackers ? `, ${trackers} on tracker list` : ''})`;
  const ul = $('tp');
  const draw = (n) => {
    ul.replaceChildren(...list.slice(0, n).map((t) => h('li', {},
      h('span', {}, t.domain, t.tracker ? h('span', { class: 'tag tracker', text: 'tracker list' }) : null),
      h('span', { class: 'muted small', text: `${t.count} request${t.count === 1 ? '' : 's'}` }))));
    if (!list.length) ul.append(h('li', { class: 'muted', text: 'None observed.' }));
  };
  draw(8);
  const more = $('more-tp');
  more.hidden = list.length <= 8;
  more.textContent = `Show all ${list.length}`;
  more.onclick = () => { draw(list.length); more.hidden = true; };
  $('tp-card').hidden = false;
}

function renderSummary(report) {
  $('level').textContent = report.level;
  $('level').className = `badge ${report.level}`;
  $('score').textContent = report.score;
  $('config-label').textContent = `Engine: ${report.configLabel}`;
  const ol = $('reasons');
  const draw = (n) => {
    ol.replaceChildren(...report.reasons.slice(0, n).map((r) =>
      h('li', {}, r.text, h('span', { class: 'pts', text: `+${Math.round(r.points * 10) / 10}` }),
        r.part !== 'rules' ? h('span', { class: 'tag', text: r.part }) : null)));
    if (!report.reasons.length) ol.append(h('li', { class: 'muted', text: 'Nothing was flagged on this page.' }));
  };
  draw(3);
  const more = $('more-reasons');
  more.hidden = report.reasons.length <= 3;
  more.textContent = `Show all ${report.reasons.length} reasons`;
  more.onclick = () => { draw(report.reasons.length); more.hidden = true; };
  const notes = report.notes ?? [];
  $('notes').hidden = !notes.length;
  $('notes').textContent = notes.join(' · ');
  $('summary').hidden = false;
}

function renderCategory(info) {
  const card = $('category-card');
  if (!info) { card.hidden = true; return; }
  const box = $('category'); box.replaceChildren();
  if (info.uncertain) box.append(h('p', { class: 'muted', text: 'Too little text on this page to tell reliably.' }));
  box.append(h('p', {}, 'Looks like ', h('strong', { text: info.top.category }),
    ` (${pct(info.top.p)} confidence, ${info.method}).`));
  const others = info.ranked.slice(1, 3).map((c) => `${c.category} ${pct(c.p)}`).join(', ');
  if (others) box.append(h('p', { class: 'muted small', text: `Next most likely: ${others}.` }));
  card.hidden = false;
}

function renderPolicy(info) {
  const card = $('policy-card');
  if (!info) { card.hidden = true; return; }
  const box = $('policy'); box.replaceChildren();
  if (!info.checked) {
    box.append(h('p', { text: info.message }));
  } else {
    box.append(h('p', { class: 'small muted', text: `Read ${info.segments} passages from ${info.url}.` }));
    const ul = h('ul', { class: 'claims' });
    for (const c of info.findings) ul.append(h('li', { text: c }));
    box.append(ul);
    box.append(h('p', { class: 'muted small', text: 'Mismatches are possible inconsistencies found by an automated reader, not proof.' }));
  }
  card.hidden = false;
}

function renderAll(scan, report) {
  $('site').textContent = scan.origin;
  renderSummary(report);
  renderPermissions(scan);
  renderCategory(report.info?.necessity);
  renderPolicy(report.info?.policy);
  renderThirdParties(scan);
}

// ---------- settings shortcut ----------
function wireSettingsShortcut(origin) {
  const url = `chrome://settings/content/siteDetails?site=${encodeURIComponent(origin)}`;
  $('settings-url').textContent = url;
  $('open-settings').onclick = async () => {
    try { await chrome.tabs.create({ url }); }
    catch { $('settings-fallback').hidden = false; }
  };
  $('copy-settings').onclick = () => navigator.clipboard.writeText(url).then(() => { $('copy-settings').textContent = 'Copied'; });
}

// ---------- advanced ----------
async function renderBaselineStatus() {
  const s = await getSettings();
  const n = ((await chrome.storage.local.get(BASELINE_KEY))[BASELINE_KEY] ?? []).length;
  $('baseline-toggle').checked = s.baselineEnabled;
  $('baseline-status').textContent = !s.baselineEnabled
    ? 'Off. When on, PermissionSpy stores only each site\'s hostname and six counts, at most 500 pages.'
    : n < BASELINE_MIN ? `Learning your baseline: ${n} of ${BASELINE_MIN} pages.` : `Baseline active (${n} pages stored).`;
}

async function wireAdvanced(rescan) {
  const s = await getSettings();
  const sel = $('config');
  sel.replaceChildren(...Object.entries(CONFIGS).map(([k, c]) => h('option', { value: k, text: `${k} · ${c.label}` })));
  sel.value = s.config;
  sel.onchange = async () => { await saveSettings({ config: sel.value }); rescan(); };
  $('baseline-toggle').onchange = async (e) => { await saveSettings({ baselineEnabled: e.target.checked }); renderBaselineStatus(); };
  $('clear-history').onclick = async () => {
    const all = await chrome.storage.local.get(null);
    await chrome.storage.local.remove([BASELINE_KEY, ...Object.keys(all).filter((k) => k.startsWith(REPORT_PREFIX))]);
    renderBaselineStatus();
  };
  $('rescan').onclick = rescan;
  renderBaselineStatus();
}

// ---------- main ----------
async function scanAndRender(tab, { showCached = false } = {}) {
  const settings = await getSettings();
  let origin;
  try { origin = new URL(tab.url ?? '').origin; } catch {}
  if (showCached && origin) {
    const key = REPORT_PREFIX + origin + '|' + settings.config;
    const cached = (await chrome.storage.local.get(key))[key];
    if (cached) { renderAll(cached.scan, cached.report); setStatus('Showing the last result while rescanning…'); }
  }
  const scan = await collectFromTab(tab.id);
  wireSettingsShortcut(scan.origin);
  const progress = (text) => setStatus(text);
  setStatus('Loading the on-device models…');
  const report = await analyse(scan, settings.config, layers, { progress, tabId: tab.id });
  if (report.info?.anomaly?.message) $('baseline-status').textContent = report.info.anomaly.message;
  if (!scan.trackerListAvailable) report.notes.push('Tracker list missing from this build');
  renderAll(scan, report);
  setStatus('');
  // Cache by origin so reopening is instant. Page text is not stored.
  const { text, description, events, ...lean } = scan;
  await chrome.storage.local.set({ [REPORT_PREFIX + scan.origin + '|' + settings.config]: { scan: lean, report, at: Date.now() } });
  return { scan, report };
}

// Evaluation mode (used by eval/run_scans.mjs): run every configuration on the SAME scan.
async function runEval(tab) {
  const t0 = performance.now();
  const scan = await collectFromTab(tab.id);
  const collectMs = Math.round(performance.now() - t0);
  const results = {};
  for (const name of Object.keys(CONFIGS)) {
    const t1 = performance.now();
    results[name] = await analyse(scan, name, layers, { tabId: tab.id });
    results[name].totalMs = Math.round(performance.now() - t1);
  }
  window.__PS_EVAL__ = { scan, results, collectMs, modelLoadMs: { ...loadTimings }, chrome: navigator.userAgent };
  document.body.dataset.evalDone = '1';
  setStatus(`Evaluation done for ${scan.origin}`);
}

async function main() {
  const tab = await getTargetTab();
  const url = tab?.url ?? '';
  if (tab?.url !== undefined && !/^https?:/.test(url)) {
    setStatus('PermissionSpy only inspects normal web pages (http and https). Browser pages such as chrome:// are protected.', true);
    return;
  }
  if (EVAL) {
    try { await runEval(tab); } catch (e) { window.__PS_EVAL__ = { error: e.message }; document.body.dataset.evalDone = '1'; }
    return;
  }
  const rescan = () => scanAndRender(tab).catch((e) => setStatus(e.message, true));
  await wireAdvanced(rescan);
  try { await scanAndRender(tab, { showCached: true }); }
  catch (e) { setStatus(e instanceof ScanError ? e.message : `Scan failed: ${e.message}`, true); }
}

main();
