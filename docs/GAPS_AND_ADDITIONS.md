# Gaps filled and additions

The proposal and implementation guide fix most of the design. This file lists every decision we made where they were silent, and every place we went beyond them, so each can be explained in the evaluation.

## Extension

| # | Gap or addition | What we did | Why |
|---|---|---|---|
| G1 | The guide's hooks record only *requests* | The hooks also record when a call **succeeds** (stream returned, success callback fired, notification permission granted) | The proposal requires keeping *requested*, *granted* and *used* separate. The browser gives "granted"; only the hook can see "used". |
| G2 | Requests made inside iframes | The collector also runs in all frames. Child frames forward validated events to the service worker, which keeps them per tab in `chrome.storage.session` | Each frame has its own `window`, so the top frame never sees an iframe's `postMessage`. |
| G3 | How untrusted hook messages are handled | Strict shape validation, only known fields copied, at most 200 events, re-validated in the worker (`shared/evidence.js`) | The page can forge messages (threat T1). |
| G4 | How the personal baseline gets data | When the user opts in, the top-frame collector sends a summary 5 s after load and the worker stores the hostname plus six counts | Recording only when the popup opens would take very long to reach the 50-page cold-start threshold. |
| G5 | R5 (no HTTPS) on test pages | `localhost` / `127.0.0.1` are not penalised | They are secure contexts used for the controlled pages; otherwise every controlled page would gain 10 points. |
| G6 | Tracker list licence | `build-trackers.mjs` (Node) fetches EasyPrivacy at build time, skips `$domain=`-restricted rules, retries on network errors | Same approach as the guide's Python script, but needs no Python just to build the extension. The list is never committed. |
| G7 | Popup injection risk | All page-derived text is rendered via `textContent` | Titles and policy text are attacker-controlled (threat T4). |
| G8 | Report caching | Cached per origin **and configuration**, without page text | Instant reopen without storing page content. |
| G9 | Evaluation driver | Instead of only a manual "developer button", the popup has an evaluation mode (`?tab=<id>&eval=1`) driven by Playwright (`scripts/run-scans.mjs`) | Every configuration sees an identical scan, and the 29-site run is repeatable. |
| G10 | Notification state cross-check | If `permissions.query({name:'notifications'})` fails, fall back to `Notification.permission` | Suggested in the guide's testing notes. |
| G11 | Policy fetch details | Max 2 MB, HTML/text only, `<li>` that wrap paragraphs skipped, duplicates removed, header/footer/nav/forms removed | Bounds latency and avoids counting the same text twice. |
| G12 | Settings shortcut | Verified that Chromium lets an extension open `chrome://settings/content/siteDetails?site=…` via `chrome.tabs.create`; the copy-address fallback is kept | Fallback in case a Chrome version blocks it. |

## ML layers

| # | Gap or addition | What we did | Why |
|---|---|---|---|
| L1 | Who wrote the category examples | 160 training examples (16 × 10) and 40 dev examples (4 × 10) were **drafted with an AI assistant (Claude) and must be reviewed by the team**, as the guide requires disclosure. They use invented site names and no text from the test sites. Ideally a different member rewrites the dev set. | Time; disclosure is required by the guide. |
| L2 | Zero-shot category descriptions | One sentence per category, in `extension/data/categories.json` (`zeroShotDescriptions`) | C1 needs them; the guide only gave two examples. |
| L3 | Zero-shot temperature | Chosen on the dev set by log-loss (it changes confidence, not the predicted category) | The guide says "tune T on the dev set" without a criterion. |
| L4 | Zero-shot in the browser | The base MiniLM is bundled as a second encoder (`models/minilm`, also used by the policy check); category description embeddings are computed in the browser with the same model | Keeps page and description embeddings consistent after int8 quantisation. |
| L5 | Near-empty pages | Necessity points are halved when the classifier input is under 50 characters, as well as when top probability < 0.4 | The guide says to "mark the result uncertain" for login walls; halving makes that affect the score. |
| L6 | Necessity for granted-only permissions | Permissions granted earlier but not requested on this page are judged too | A granted camera on a recipe site matters even if the page did not call it this time. |
| L7 | OPP-115 test-site leakage | OPP-115 policies whose domain is in `eval/sites.csv` are forced into the OPP-115 *test* split and never used for training or threshold tuning | The guide's rule: training data never includes a test site. |
| L8 | Policy segment batching and cache | Segments are labelled in batches of 8 with a progress message; results are cached by policy URL for 24 h | Bounds latency; the guide asks for a progress bar. |
| L9 | M2 for camera and microphone | One regex covers both (`camera|microphone|audio|video|photo`), as in the guide | A policy that mentions "audio" or "video" counts as mentioning the microphone/camera. |
| L10 | Isolation Forest tree building | When the randomly chosen feature is constant in a node, the next non-constant feature is tried before making a leaf | Several baseline features (e.g. HTTPS) are often constant; the guide's version stopped early there. |
| L11 | C4 in the evaluation | The evaluation uses a fresh browser profile, so no personal baseline exists and C4 is in cold start (identical to C3). The forest is evaluated separately on synthetic data, including a parity check against scikit-learn. | An honest baseline needs weeks of one person's browsing. |
| L13 | OPP-115 segment labels | **Majority vote**: a segment gets a category if at least 2 of its 3 annotators gave it that category (counted from `annotations/`). The guide said to use the consolidated files; `--labels consolidated` is kept as an option. | Consolidation merges practices only when their details closely overlap. Counting only merged practices kept 304 *Third Party Sharing* segments (1,625 segments unlabelled); counting singlets too adds labels from a single annotator. Majority vote gives 945 and leaves 63 segments unlabelled, and is the usual approach in OPP-115 work. |
| L14 | OPP-115 split | 91 / 12 / 12 policies (train / validation / test), seed 42. amazon.com, reddit.com and bankofamerica.com, which are also in our test set, are forced into the OPP-115 test split. The derived segment CSV is not committed (licence). | Split by policy as the guide requires; no test-site policy is trained on. |
| L15 | Notebooks | The guide suggested notebooks; we used plain Python scripts (`ml/scripts/`) with docstrings instead, and a study guide (PART_2.md) | Scripts are easier to rerun exactly and to review in git. |
| L12 | ONNX export | `ml/scripts/export_onnx.py` uses `torch.onnx.export` directly (no optimum dependency) and int8 dynamic quantisation, and writes `extension/models/SHA256SUMS` | Fewer moving parts on Python 3.14; hashes support the supply-chain mitigation (T8). |
| L16 | Policy model approach | **Changed from the proposal.** The shipped policy model is frozen base-MiniLM embeddings plus one logistic regression per OPP-115 label (`train_policy_head.py`, weights in `policy-head.json`). The planned end-to-end fine-tune (`train_policy.py`) is kept as an experiment. | On the 12 held-out policies, two CPU fine-tunes reached macro-F1 0.28 and 0.49; the frozen model reached 0.65 (0.63 with the int8 encoder the browser runs). It also reuses the MiniLM already bundled for zero-shot, so the extension ships two encoders instead of three. |
| L17 | Tokenizer length | The bundled base-MiniLM tokenizer is set to truncate at 256 tokens (it shipped with 512) | sentence-transformers, which produced the training embeddings, truncates at 256; the browser must see the same input. |
| L18 | Parity script on Windows | `parity.mjs` replaces the native image library `sharp` with an empty module | Smart App Control blocked its DLL; no images are processed. |

## Test set and evaluation

| # | Gap or addition | What we did |
|---|---|---|
| E1 | Which 30 sites | Three per category from the Tranco list (ID N2V3W, 1 Dec 2026), English homepages. Sites likely to block automation (reuters.com, etsy.com, walmart.com) and the login-walled x.com were avoided; a few hard cases (login walls, marketing pages, a text-light portal) were kept on purpose. See `eval/sites.csv`. |
| E2 | Site 2 excluded | theguardian.com stays in the fixed list but is excluded from automated scans at the team's request after the ClickFix encounter (SECURITY_ANALYSIS.md §6). Results are reported for 29 live sites. |
| E3 | Labels | One member rated each site's **overall risk** (low/medium/high) before seeing tool output. Because there is one rater and the labels are risk levels rather than categories, kappa is not computed; we compare the tool's level with the rating. Multi-rater labelling is future work. |
| E4 | Controlled page content | Written by us: A is a bicycle-history article, B a lemon-drizzle-cake recipe that requests three permissions at load, C a sleep-tips article that loads four analytics libraries (unconfigured, so they send no measurements) and five public CDN assets. |
| E5 | Cookie banners | Never clicked during scans (the protocol asks for one consistent rule). |
