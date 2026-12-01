# PermissionSpy architecture

PermissionSpy has two halves:

1. **A Chrome extension (Manifest V3)** that runs entirely in the browser.
2. **An offline ML workflow** (Python) whose trained models are exported to int8 ONNX and bundled into the extension.

Nothing is sent to a server at any point.

## 1. Components and data flow

```mermaid
flowchart LR
  subgraph Page["Web page (tab)"]
    P[Page scripts]
    H["hooks-main.js<br/>MAIN world, all frames<br/>wraps geolocation, getUserMedia,<br/>Notification.requestPermission"]
    C["collector.js<br/>isolated world, all frames"]
    P -- calls --> H
    H -- "window.postMessage<br/>(untrusted)" --> C
  end
  SW["service-worker.js<br/>iframe events per tab (session storage)<br/>opt-in baseline (local storage)"]
  subgraph Popup["Popup (extension page)"]
    R["report.js<br/>collect → scan → layers → assess"]
    E["engine/<br/>rules · necessity · policy · anomaly · risk"]
    M["ml/<br/>transformers.js + ONNX Runtime Web (WASM)<br/>bundled models"]
    U[popup.js UI]
  end
  C -- "child frames: frame-event" --> SW
  C -- "top frame: page-summary (opt-in)" --> SW
  R -- "tabs.sendMessage: collect / fetch-policy" --> C
  R -- "get-frame-events" --> SW
  R --> E
  E --> M
  R --> U
  U -- "tabs.create chrome://settings/..." --> S[Chrome site settings]
```

### What happens when a page loads

1. **`hooks-main.js`** (MAIN world, `document_start`, all frames) replaces three functions with thin wrappers:
   - `Geolocation.prototype.getCurrentPosition` / `watchPosition`
   - `MediaDevices.prototype.getUserMedia`
   - `Notification.requestPermission`

   For every call, the wrapper posts `{kind: 'request', api, gesture}`. Here `gesture = navigator.userActivation.isActive` records whether the user had just clicked. The wrapper then calls the original function. When the call succeeds (a stream is returned, the success callback fires, or permission is granted), it posts `{kind: 'result', ok: true}`. This is how the report tells *requested* apart from *used*.

2. **`collector.js`** (isolated world, all frames) validates each message (`shared/evidence.js`) and buffers at most 200.
   - In **child frames**, it forwards events to the service worker. iframes have their own `window`, so the top frame would never see them otherwise.
   - In the **top frame**, it answers the popup's requests:
     - `collect`: permission states from `navigator.permissions.query`, third-party registrable domains from `performance.getEntriesByType('resource')`, the title, meta description, the first 2,000 characters of visible text, and the privacy-policy link.
     - `fetch-policy`: a same-site fetch with `credentials: 'omit'`. The response is parsed with `DOMParser`, and at most 80 `<p>`/`<li>` segments of 40 or more characters are kept.

3. **`service-worker.js`** keeps iframe events per tab in `chrome.storage.session` and clears them on navigation or when the tab closes. If the user opted in to the personal baseline, it stores `{hostname, six counts}` per page in `chrome.storage.local`, keeping at most 500 entries (oldest removed first).

4. **The popup** runs the pipeline in `popup/report.js` and renders the result:
   1. Collect from the top frame and add the iframe events.
   2. Mark trackers.
   3. Run the ML layers enabled by the chosen configuration.
   4. Call `assess()`.

### Why it is built this way (MV3 constraints)

| Constraint | Consequence |
|---|---|
| MV3 service workers have no DOM and can be stopped at any time | ML inference runs in the popup (an extension page). Worker state lives in `chrome.storage`, not in memory. |
| MV3 forbids remotely hosted code | Models, tokenizers and ONNX Runtime's WebAssembly files are bundled. `env.allowRemoteModels = false`. The extension-page CSP is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. |
| Hooks must exist before page scripts run | Content scripts are registered on all http(s) sites at `document_start`. Chrome shows this as "read and change data on all websites". This is the main least-privilege trade-off (see SECURITY_ANALYSIS.md). |
| No host permissions | The policy fetch runs from the content script (the page's origin) and is limited to the same site. Policies hosted on other domains are reported as "not checked". |
| Content scripts are classic scripts | The build bundles them as IIFE. The popup and worker are ES modules. |

API permissions requested: **`storage`** and **`activeTab`** only.

## 2. Risk engine

`engine/risk.js` adds up four capped parts. No single part can dominate, and every point carries a reason.

| Part | Cap | Source | What it covers |
|---|---|---|---|
| Rules | 50 | `engine/rules.js` | Permissions granted/requested, missing gesture, combinations, third parties, HTTPS |
| Necessity | 25 | `engine/necessity.js` + `ml/` | The permission does not fit the page category (ML layer 1) |
| Policy | 15 | `engine/policy.js` + `ml/` | Policy claims versus observed behaviour (ML layer 2) |
| Anomaly | 10 | `engine/anomaly.js` | Unusual compared with the user's own baseline (ML layer 3, opt-in) |

Score = sum of capped parts, at most 100. Levels: **Low** 0–29, **Medium** 30–59, **High** 60–100.

### Rules (layer 0, the baseline)

| ID | Signal | Points |
|---|---|---|
| R1 | Permission granted (camera 20, microphone 20, location 15, notifications 8); half if only requested on this page | up to 20 each |
| R2 | Requested without a user gesture | 10 per permission |
| R3 | Camera, microphone and location all granted | 10 |
| R4a | Third-party registrable domains contacted | 1 each, max 10 |
| R4b | Of those, on the EasyPrivacy list | 3 each, max 15 |
| R5 | Page not served over HTTPS (loopback test pages excepted) | 10 |

### Necessity (ML layer 1)

1. **Input.** The page text `title + '. ' + description + '. ' + first 500 characters of visible text` is embedded with MiniLM (all-MiniLM-L6-v2, mean pooling, L2-normalised).
2. **Category.** Probabilities over ten categories come from one of:
   - **zero-shot** (C1): cosine similarity to one-line category descriptions, then a temperature softmax;
   - **SetFit** (C2–C4): a contrastively fine-tuned encoder plus a logistic-regression head.
3. **Gap per permission.** For each permission that was requested or granted, the gap is computed against the expectation table (`data/expectation-table.json`, Expected = 2, Plausible = 1, Unlikely = 0):

   `gap_p = Σ_c P(c) · (2 − e[c][p]) / 2`

4. **Points.** 12.5 × gap per permission. This is halved when the top category's probability is below 0.4 or the page has under 50 characters of text, and the part is capped at 25.

Each reason states the category and its confidence.

### Policy check (ML layer 2)

1. **Labelling.** Each policy segment is embedded with the bundled base MiniLM (the same encoder as zero-shot), and ten logistic regressions trained on OPP-115 give one probability per data-practice category. A segment can get several categories. Each category has its own threshold, tuned on validation data. The proposal planned a fine-tuned MiniLM; two CPU fine-tunes scored lower than this frozen-embedding model on held-out policies (macro-F1 0.28 and 0.49 vs 0.65), so the frozen model ships (GAPS_AND_ADDITIONS.md L16).
2. **Claims.** Plain rules turn labels into claims:
   - **No-sharing claim:** a segment labelled *Third Party Sharing/Collection* that matches "do/does/will not sell/share/disclose…" or "never sell/share…".
   - **Mentions a permission topic:** regexes for location, camera/microphone and notifications.
3. **Mismatches.** All are worded as *possible*, and the part is capped at 15.

| ID | Condition | Points |
|---|---|---|
| M1 | No-sharing claim, and 3 or more known tracker domains observed | 10 |
| M2 | Location, camera or microphone requested or granted, and no segment mentions it | 5 each |
| M3 | No privacy-policy link found | 3 |

### Personal baseline (ML layer 3, stretch, opt-in)

An Isolation Forest written in JavaScript (`engine/anomaly.js`) is fitted when the popup opens: 100 trees on up to 500 stored pages, with 6 features each.

- **Cold start:** nothing is scored until 50 pages are stored.
- **Threshold:** the 95th percentile of the baseline pages' own scores.
- **Points:** `10 × min(1, (s − t) / 0.1)`.
- **Reason:** names the feature furthest from the user's median, measured in median absolute deviations.

### Configurations (ablation)

One setting drives every evaluation row (`CONFIGS` in `engine/risk.js`):

| Config | Necessity | Policy | Anomaly |
|---|---|---|---|
| C0 Rules only | off | off | off |
| C1 Zero-shot necessity | zero-shot | off | off |
| C2 SetFit necessity | SetFit | off | off |
| C3 Plus policy check | SetFit | on | off |
| C4 Plus personal baseline | SetFit | on | on |

The popup's evaluation mode (`popup.html?tab=<id>&eval=1`) runs all five configurations on one identical scan. `extension/scripts/run-scans.mjs` drives it with Playwright.

## 3. Offline ML workflow

```mermaid
flowchart LR
  A[ml/data/categories_*.csv<br/>team-written examples] --> B[train_category.py<br/>zero-shot · centroids · SetFit]
  O[OPP-115 v1.0<br/>downloaded by hand] --> P[prepare_opp115.py<br/>majority-vote labels,<br/>split by policy] --> Q[train_policy_head.py<br/>frozen MiniLM + per-label<br/>logistic regression, thresholds]
  B --> X[export_onnx.py<br/>ONNX + int8 quantisation]
  X --> Y[extension/models/]
  Q --> Y
  Y --> Z[parity.mjs<br/>JS vs Python check]
```

## 4. Storage

| Where | Key | Contents | Lifetime |
|---|---|---|---|
| `chrome.storage.session` | `frames:<tabId>` | Validated permission-API events from child frames | Cleared on navigation, tab close or browser exit |
| `chrome.storage.local` | `settings` | Chosen config, baseline opt-in | Until changed |
| `chrome.storage.local` | `report:<origin>\|<config>` | Last report for instant reopen (no page text) | Until "Clear history" |
| `chrome.storage.local` | `baseline` | Opt-in: `{hostname, six counts, time}` × up to 500 | Until "Clear history" |

Web pages and other extensions cannot read `chrome.storage`.

## 5. Source map

| File | Responsibility |
|---|---|
| `src/content/hooks-main.js` | MAIN-world wrappers; never changes page behaviour |
| `src/content/collector.js` | Evidence collection, policy fetch, baseline summary |
| `src/shared/evidence.js` | Validation of untrusted hook messages; requested / no-gesture / used summary |
| `src/shared/policy-text.js` | Policy HTML → text segments |
| `src/background/service-worker.js` | iframe events; opt-in baseline storage |
| `src/engine/*.js` | Pure scoring logic (unit-tested in Node) |
| `src/ml/*.js` | Model loading and inference in the popup |
| `src/popup/report.js` | The pipeline shared by the UI and the evaluation mode |
| `src/popup/popup.js` | Rendering (page data only via `textContent`), settings shortcut, advanced options |
| `scripts/build.mjs` | esbuild bundling; copies models, data and WASM into `dist/` |
| `scripts/build-trackers.mjs` | EasyPrivacy → `data/trackers.json` (domain rules only) |
| `scripts/run-scans.mjs` | Playwright evaluation runner |
