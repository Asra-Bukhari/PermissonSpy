# PermissionSpy

PermissionSpy is a local-only Chrome extension (Manifest V3). It shows which sensitive browser features a website can use (location, camera, microphone and notifications) and which third-party domains the page contacts. It then judges whether that access makes sense for this kind of site and whether the site's privacy policy matches what the page actually does. The result is an explainable risk score: every point has a plain-language reason, and a button opens Chrome's own site settings so you can change permissions yourself.

Everything runs inside the browser. There is no server, no remote code and no data collection.

This is an Information Security course project (FAST-NUCES Lahore). The approved proposal is in [proposal/](proposal/) and the implementation guide in [implementation/](implementation/).

| Document | What it covers |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, data flow, MV3 constraints, the risk engine |
| [docs/SECURITY_ANALYSIS.md](docs/SECURITY_ANALYSIS.md) | Threat model, findings, results, performance, lessons learned, ClickFix case study |
| [docs/GAPS_AND_ADDITIONS.md](docs/GAPS_AND_ADDITIONS.md) | Decisions made where the proposal left gaps |
| [docs/USABILITY_TEST.md](docs/USABILITY_TEST.md) | Task sheet and questionnaire for the 5-person usability check |
| [docs/PART_1.md](docs/PART_1.md), [PART_2.md](docs/PART_2.md), [PART_3.md](docs/PART_3.md) | Study guides for each part of the project |

## Repository layout

```
extension/            Chrome extension (JavaScript, built with esbuild)
  manifest.json
  src/content/        hooks-main.js (MAIN world API hooks), collector.js (isolated world)
  src/background/     service-worker.js (iframe events, opt-in baseline)
  src/engine/         rules, necessity, policy, anomaly, risk combination (pure, unit-tested)
  src/ml/             in-browser model loading and inference (transformers.js)
  src/popup/          popup UI and the report pipeline
  data/               expectation table, categories (trackers.json is fetched at build time)
  models/             bundled int8 ONNX models + tokenizers
  test/, e2e/         unit tests (node --test) and Playwright end-to-end tests
ml/                   Python: training data, training/export scripts, results
eval/                 test set, labels, controlled pages, scan results, ablation script
docs/                 documentation
```

## Quick start (demo in about 5 minutes)

Requirements: Node.js 20 or newer (tested with 24), Google Chrome, Windows/macOS/Linux.

```bash
cd extension
npm install
npm run trackers      # downloads EasyPrivacy and extracts tracker domains (not committed: GPL/CC BY-SA)
npm run build         # writes extension/dist/
```

Load it in Chrome:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/dist` folder.
4. Pin PermissionSpy from the puzzle-piece menu.

Pages that were already open before you loaded the extension must be reloaded, because the hooks have to be in place before the page's own scripts run.

### Controlled demo pages

```bash
cd extension
npm run serve         # http://localhost:8080/a/  /b/  /c/
```

| Page | What it does | Expected |
|---|---|---|
| `/a/` informational | Plain article, one first-party script, honest policy | Low, nothing flagged |
| `/b/` recipe blog | Asks for location, microphone and notifications at load with no click; policy never mentions them | High (Medium with rules only) |
| `/c/` third-party heavy | Loads analytics libraries and CDN assets; policy says "we do not share" | Medium (Low with rules only) |

`localhost` is a secure context, so the permission APIs work without HTTPS.

### Using the popup

- **Score and level** (Low 0–29, Medium 30–59, High 60–100), with the top three reasons. "Show all" lists every reason and its points.
- **Permissions:** the browser's own setting (Allowed / Blocked / Ask) and what this page did: not asked, asked after a click, asked without a click, or used.
- **What kind of site is this?** The ML category and its confidence.
- **Privacy policy check:** possible mismatches between the policy and the observed behaviour.
- **Third-party connections,** with EasyPrivacy matches marked. A connection is not proof of tracking.
- **Change these in Chrome's site settings** opens `chrome://settings/content/siteDetails?site=<origin>`. If Chrome blocks that, the popup shows the address with a Copy button.
- **Advanced:** pick the engine configuration (C0–C4), opt in to the personal baseline, rescan, or clear history.

## Tests

```bash
cd extension
npm test              # unit tests: engine, rules, evidence validation, necessity, policy claims, Isolation Forest
npx playwright install chromium   # once
npm run e2e           # builds, loads the extension in Chromium, scans the controlled pages
```

## ML workflow (optional: the trained models are already committed)

Requirements: Python 3.10+ (tested with 3.14 on CPU; no GPU needed).

```bash
python -m venv .venv
.venv\Scripts\activate          # Windows;  source .venv/bin/activate on macOS/Linux
pip install -r ml/requirements.txt
```

| Step | Command | Output |
|---|---|---|
| Category models (zero-shot, centroids, SetFit) | `python ml/scripts/train_category.py` | `ml/models/category-*`, metrics in `ml/results/` |
| Export the encoders to ONNX (int8) | `python ml/scripts/export_onnx.py` | `extension/models/minilm`, `extension/models/category` |
| Policy model (OPP-115) | `python ml/scripts/prepare_opp115.py` then `python ml/scripts/train_policy_head.py` | `extension/models/policy-head.json`, `ml/results/policy_metrics.json` |
| Policy fine-tune experiment (not shipped, about 1.5 h on CPU) | `python ml/scripts/train_policy.py --lr 2e-4 --epochs 5` | `ml/results/policy_finetune_metrics.json` |
| JS vs Python parity | `node ml/scripts/parity.mjs` | `ml/results/parity.json` |

Each script's docstring explains its step, and [docs/PART_2.md](docs/PART_2.md) walks through the method. OPP-115 must be downloaded from <https://usableprivacy.org/data> (research, teaching and scholarship use only) into `ml/data/raw/`; see `ml/scripts/prepare_opp115.py`.

> Note for Windows: on the development machine, Windows Smart App Control blocked the compiled DLLs of pandas 3.x and ml_dtypes 0.7.x. `ml/requirements.txt` pins pandas < 3 and ml_dtypes < 0.6, whose builds were allowed. It also blocked the native image library `sharp` that transformers.js loads in Node; `parity.mjs` replaces it with an empty module because no images are processed. No security setting was changed.

## Evaluation

```bash
cd extension
node scripts/run-scans.mjs              # scans eval/sites.csv (skips excluded rows) + pages A-C, all configs
cd ..
python eval/ablation.py                 # writes eval/results/ (tables used in SECURITY_ANALYSIS.md)
```

Scans are saved as JSON in `eval/scans/` and the ablation script only reads those files. Every configuration therefore sees identical input.

## Privacy

- **No data leaves the browser.** The extension makes no network requests of its own, with one exception. When you open the popup, it fetches the site's own privacy policy (same site only, without cookies) so it can be checked.
- **Models are bundled** with the extension; `allowRemoteModels` is off.
- **The personal baseline is off by default.** When on, it stores only a hostname and six counts per page, at most 500 entries, and you can clear it at any time.

## Third-party credits

- **OPP-115** corpus: S. Wilson et al., "The Creation and Analysis of a Website Privacy Policy Corpus", ACL 2016. Used under its research/teaching licence; the data is not redistributed here.
- **EasyPrivacy:** © The EasyList authors, GPLv3 / CC BY-SA 3.0, <https://easylist.to/>. Downloaded at build time, not redistributed.
- **Tranco** list (ID N2V3W, 1 Dec 2026): V. Le Pochat et al., NDSS 2019. Used only to choose test sites.
- **MiniLM / all-MiniLM-L6-v2:** W. Wang et al., NeurIPS 2020; sentence-transformers (Apache 2.0).
- **SetFit:** L. Tunstall et al., 2022 (Apache 2.0).
- **transformers.js** and **ONNX Runtime Web** (Apache 2.0 / MIT); **tldts** (MIT).
- **Isolation Forest:** F. T. Liu, K. M. Ting, Z.-H. Zhou, ICDM 2008.

## Team

Shizza Razzaq (23L-0941), Asra Bukhari (23L-0703), Maryam Batool (23L-3083). Supervisor: Professor Usman Aamer.
