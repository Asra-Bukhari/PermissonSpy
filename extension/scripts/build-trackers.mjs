// Downloads EasyPrivacy and keeps plain domain rules such as ||tracker.example^.
// The list is fetched at build time and NOT committed (it is GPLv3 / CC BY-SA 3.0,
// (c) The EasyList authors, https://easylist.to/). This is a domain-level approximation:
// path rules, cosmetic rules and per-site exceptions are ignored.
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const URL_ = 'https://easylist.to/easylist/easyprivacy.txt';
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/trackers.json');

async function download(tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(URL_);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      if (i >= tries) throw new Error(`EasyPrivacy download failed: ${e.message}`);
      console.warn(`Download attempt ${i} failed (${e.message}); retrying`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}
const text = await download();
const rule = /^\|\|([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\^(\$[^#]*)?$/;
const domains = new Set();
for (const line of text.split(/\r?\n/)) {
  const m = rule.exec(line.trim());
  // Skip rules restricted to particular sites ($domain=...) or exceptions; they are not general trackers.
  if (m && !(m[2] ?? '').includes('domain=')) domains.add(m[1]);
}
await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, JSON.stringify({
  source: URL_, fetched: new Date().toISOString(),
  licence: 'GPLv3 or CC BY-SA 3.0, (c) The EasyList authors',
  domains: [...domains].sort(),
}));
console.log(domains.size, 'tracker domains written to', out);
