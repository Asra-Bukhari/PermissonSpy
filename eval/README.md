# Evaluation files

| File | What it is |
|---|---|
| `sites.csv` | The fixed test set: 30 English homepages, 3 per category, from the Tranco list (ID N2V3W, downloaded 1 Dec 2026). `scan=excluded` rows are never visited (site 2, see docs/SECURITY_ANALYSIS.md §6). `proposed_category` is the grouping used to pick the sites; it is **not** a team gold label. |
| `labels_abdul.csv` | One team member's overall risk rating (low / medium / high) per site, made before seeing any tool output. One rater only, so no inter-annotator agreement is computed. |
| `controlled_pages/` | Pages A, B, C with known expected results, plus `serve.mjs` (localhost server). |
| `scans/` | One JSON per site from `extension/scripts/run-scans.mjs`: the scan (permission states, events, third parties, page text excerpt, policy link) and the score, level and reasons for each configuration C0–C4, plus timings. Contains no personal data. |
| `ablation.py` | Reads only the saved files and writes `results/ablation.md` and `results/ablation.json`. |
| `results/` | Generated tables used in docs/SECURITY_ANALYSIS.md. |

## Reproduce

```bash
cd extension
npm run build
node scripts/run-scans.mjs            # all non-excluded sites + controlled pages
cd ..
.venv/Scripts/python eval/ablation.py # or .venv/bin/python on macOS/Linux
```

## Run conditions to record

Each scan file records:

- the date and browser version;
- headless mode;
- the cookie-banner rule ("never clicked").

The tester's **region is not recorded automatically**. Add it here by hand, because sites differ by region.

- Region of the machine that ran the scans: **Lahore, Pakistan.** This is visible in the scans themselves: weather.com redirected to the Lahore forecast, and Uber and Netflix showed Pakistani pages and prices.

## Run of 2 Dec 2026 (the results in docs/SECURITY_ANALYSIS.md)

- **28 of 29 non-excluded sites scanned.** tumblr.com did not resolve: the local DNS resolver answered "Query refused".
- **9 of the 28 returned a bot check, an access-denied page or an error page** instead of the homepage. `ablation.py` flags them from the captured title and text and reports results with and without them. No attempt was made to get past the checks.
- **The three controlled pages are included** as ids A, B and C.
