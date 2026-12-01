// Evaluation runner: scans the fixed test set (eval/sites.csv, rows with scan=yes) and the three
// controlled pages, running all five configurations (C0-C4) on the SAME scan of each page.
// One JSON file per site is written to eval/scans/; eval/ablation.py only reads those files.
//
// Rules (from the evaluation protocol): cookie banners are never clicked, nothing is typed,
// each page gets a fixed settle time, and excluded sites are never visited.
//
// Usage (from extension/): node scripts/run-scans.mjs [--only controlled|live] [--ids 1,3,5]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { launch, scanUrl } from '../e2e/harness.mjs';
import { startServer } from '../../eval/controlled_pages/serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'eval/scans');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const ids = args.includes('--ids') ? new Set(args[args.indexOf('--ids') + 1].split(',')) : null;

// Hard block: the team asked that this site never be visited again (see SECURITY_ANALYSIS.md §6).
const NEVER_VISIT = ['theguardian.com'];
const blocked = (host) => NEVER_VISIT.some((d) => host === d || host.endsWith('.' + d));

function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    const cells = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { cells.push(cur); cur = ''; } else cur += ch;
    }
    cells.push(cur); rows.push(cells);
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const sites = parseCsv(await readFile(path.join(ROOT, 'eval/sites.csv'), 'utf8'));
await mkdir(OUT, { recursive: true });

const server = await startServer(8080);
const h = await launch();
await h.context.route('**/*', (route) => {
  try { if (blocked(new URL(route.request().url()).hostname)) return route.abort('blockedbyclient'); } catch {}
  return route.continue();
});
const chromeVersion = h.context.browser()?.version() ?? (await h.sw.evaluate(() => navigator.userAgent));

const jobs = [];
if (only !== 'live')
  for (const [id, name] of [['A', 'a'], ['B', 'b'], ['C', 'c']])
    jobs.push({ id, domain: `controlled-${name}`, url: `http://localhost:8080/${name}/`, category: null, settleMs: 4000 });
if (only !== 'controlled')
  for (const s of sites) {
    if (ids && !ids.has(s.id)) continue;
    if (s.scan !== 'yes' || blocked(new URL(s.url).hostname)) { console.log(`skip ${s.id} ${s.domain} (${s.scan})`); continue; }
    jobs.push({ id: s.id, domain: s.domain, url: s.url, category: s.proposed_category, settleMs: 6000 });
  }

for (const job of jobs) {
  const t0 = Date.now();
  const record = {
    id: job.id, domain: job.domain, url: job.url, proposedCategory: job.category,
    scannedAt: new Date().toISOString(), browser: `Chromium ${chromeVersion}`, headless: process.env.HEADED !== '1',
    protocol: { cookieBanners: 'never clicked', settleMs: job.settleMs },
  };
  try {
    const r = await scanUrl(h, job.url, { settleMs: job.settleMs });
    Object.assign(record, {
      finalUrl: r.finalUrl, httpStatus: r.httpStatus, scan: r.scan, results: r.results,
      perf: { wallMs: r.wallMs, collectMs: r.collectMs, modelLoadMs: r.modelLoadMs, jsHeapMB: r.jsHeapMB },
    });
    const lv = Object.entries(r.results).map(([c, x]) => `${c}=${x.score}/${x.level[0]}`).join(' ');
    console.log(`${job.id.padStart(2)} ${job.domain.padEnd(22)} ${lv}  (${Math.round((Date.now() - t0) / 1000)}s)`);
  } catch (e) {
    record.error = String(e.message ?? e).slice(0, 300);
    console.log(`${job.id.padStart(2)} ${job.domain.padEnd(22)} ERROR ${record.error}`);
  }
  await writeFile(path.join(OUT, `${String(job.id).padStart(2, '0')}_${job.domain}.json`), JSON.stringify(record, null, 1));
}

await h.close();
server.close();
