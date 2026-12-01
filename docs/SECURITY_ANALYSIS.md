# PermissionSpy security analysis

This document covers:

- the threat model for the extension itself;
- findings from building and testing it;
- the evaluation results, ablation and performance;
- a real-world attack the tool cannot detect;
- limitations and lessons learned.

> **Status.** Sections marked *pending* depend on work that is still running (ML phases) or that only the team can do (usability test, multi-rater labels). Numbers are filled in only once measured. Nothing in this document is estimated or invented.

## 1. What we protect and from whom

**Assets.** The user's privacy decisions (which sites get location, camera, microphone and notifications), the integrity of the advice PermissionSpy gives, and any history it stores.

**Adversaries.**

| Adversary | Capability |
|---|---|
| A hostile or careless website | Runs arbitrary JavaScript in the page, controls page text and its privacy policy, can embed iframes |
| A third-party script on a benign site | Same as above, but within someone else's page |
| A compromised dependency or model file | Code or weights inside the extension package |
| Someone with access to the browser profile or device | Can read local extension storage |

**Out of scope** (as in the proposal): proving a site's intentions, detecting every malicious site, inspecting protected browser pages (`chrome://`, the Web Store), and attacks that happen outside the browser.

## 2. Threat model

| # | Threat | Impact | Mitigation in PermissionSpy | Residual risk |
|---|---|---|---|---|
| T1 | A page forges or suppresses the hook's `postMessage` events, or calls the original APIs through a fresh iframe / saved reference | Wrong or hidden "requested" evidence | Messages are treated as untrusted evidence: strict shape check, only known fields copied, at most 200 kept, re-validated in the service worker (`shared/evidence.js`). Permission **states** come from the browser (`navigator.permissions.query`), never from the page. Hooks run in all frames at `document_start`. | A determined page can evade request hooks (e.g. grab the original function before our wrapper in a race on a new frame, or forge "after a click"). State-based rules (R1 granted, R3) still work. |
| T2 | A page detects the extension (wrapped functions, `toString`, timing) | The site learns the user runs PermissionSpy (fingerprinting signal) | Thin pass-through wrappers that keep `name`/`length`; try/catch everywhere so the page never breaks | Detectable by a determined page (`Function.prototype.toString` reveals the wrapper). |
| T3 | Content scripts run on all websites | Largest attack surface; the user must trust our code with every page | No network requests of its own, no remote code (MV3), no `eval`, strict extension-page CSP, all dependencies and models bundled, only `storage` + `activeTab` API permissions, source open for review | Early hooks need the broad grant. An on-demand mode using only `activeTab` would avoid it but could not see requests made before the popup opens. **This is the main least-privilege trade-off.** |
| T4 | Hostile page text or policy text injected into the popup (XSS in an extension page) | Script running with extension privileges | All page-derived strings (title, domains, policy text, category reasons) are rendered with `textContent`; no `innerHTML` with page data; CSP `script-src 'self'` blocks inline script even if markup slipped through | None known. |
| T5 | Adversarial text aimed at the ML models (hidden text, keyword stuffing, policy wording) | Wrong category or policy labels, so a wrong score | Each ML part is capped (25 / 15 / 10 of 100), confidence is always shown, low-confidence or near-empty pages halve the necessity points, and model output never changes permissions or runs code | The models can be fooled; scores are advisory. |
| T6 | Fetching the privacy policy | The site sees one extra request and learns the user opened the popup | Same-site URLs only, `credentials: 'omit'` (no cookies), only when the user opens the popup, at most 2 MB read, HTML only | One extra cookieless request is visible to the site. |
| T7 | Local baseline history | Browsing pattern stored on the device | Off by default (opt-in), hostname plus six numbers only, 500-entry cap, "Clear history" button; `chrome.storage.local` is not readable by web pages or other extensions | Malware or anyone with access to the browser profile can read it. |
| T8 | Supply chain (npm packages, model files, tracker list) | A tampered dependency or model | Versions locked (`package-lock.json`), `npm audit`, SHA-256 of each model file recorded in `extension/models/SHA256SUMS`, `allowRemoteModels = false` so nothing is fetched at runtime; EasyPrivacy is fetched only at build time | Trust in upstream projects remains. |
| T9 | Messages to the service worker from other contexts | Poisoned per-tab evidence or baseline | Only our own content scripts and pages can send runtime messages (no `externally_connectable`); the worker re-validates event shape and only accepts the baseline summary from top frames (`frameId === 0`) | A page can still feed false events through T1. |
| T10 | False positives and false negatives | Users ignore real risks or panic needlessly | Explainable reasons with points, confidence shown, "possible" wording for policy mismatches, third parties explicitly "not proof of tracking", and a written list of what the tool does not claim | Unavoidable at prototype quality. |

## 3. Findings

Observations from building and testing the prototype, each tied to evidence in this repository.

1. **The three states really are different, and the UI must keep them apart.** On controlled page B under automated Chromium, the browser auto-denied all three prompts. The permission *state* was "denied" while the page had still *requested* location, microphone and notifications without a click. A tool that only read permission states would have shown a clean page. (`extension/e2e/controlled.test.js`)
2. **Rules alone cannot express "this permission does not fit this site".** Page B maxes out the rules part (raw 51.5, capped at 50 → Medium) and still cannot reach High. Reaching High needs the necessity signal. This is exactly the gap the ML layer is meant to fill, and it shows up in the ablation (§4.1).
3. **Tracker matching is a domain-level approximation, and it misses big names.** EasyPrivacy lists `doubleclick.net` and `connect.facebook.net` only as path-specific or ad rules, so a plain-domain extraction (47,516 domains on 1 Dec 2026) does not include them. Counting trackers by domain therefore under-counts on some pages. A third-party connection is never reported as proof of tracking.
4. **Iframes need their own channel.** Hooks run in every frame, but each frame has its own `window`, so the top frame never sees an iframe's permission calls. Child-frame collectors forward validated events to the service worker, which combines them per tab.
5. **Page-controlled strings are the main injection surface of the popup.** Titles, domains and policy text are attacker-controlled. The popup renders them only with `textContent`, and the CSP blocks inline script.
6. **The Isolation Forest cannot tell "far beyond anything seen" from "at the edge of what was seen".** Its random splits are drawn only inside the observed range of each feature. A page with 60 third parties therefore follows exactly the same path as the busiest page in the baseline (11), and gets the same score. In our unit test, a page with 60 third parties and 25 trackers scored 0.563 against a threshold of 0.665 and was *not* flagged. The same page that also requested a permission (a rare combination in that baseline) scored 0.715 and was flagged. This test is kept as a documented known limitation (`extension/test/anomaly.test.js`). A simple fix would be a separate range check (a value above the baseline maximum is unusual by definition) next to the forest.

## 4. Results

### 4.1 Controlled pages (truth known by construction)

Measured by `npm run e2e` (Playwright, Chromium, headless; prompts auto-denied).

| Page | Expected | C0 Rules only | C1 Zero-shot | C2 SetFit | C3 + policy | C4 + baseline |
|---|---|---|---|---|---|---|
| A: Informational | Low | **0 Low** ✔ | pending | pending | pending | pending |
| B: Over-permissioned recipe blog | High | **50 Medium** ✘ | pending | pending | pending | pending |
| C: Third-party heavy, "no sharing" policy | Medium or High | **21 Low** ✘ | pending | pending | pending | pending |

Rules only: **1 of 3** controlled pages correct. Both misses come from signals that rules cannot see: necessity for page B and the policy mismatch for page C.

### 4.2 Category model

Dev set: 40 examples (4 per category) from `ml/results/category_metrics.json`.

| Method | Used in | Correct (of 40) | Macro-F1 |
|---|---|---|---|
| Zero-shot (description similarity, T = 0.02) | C1 | 38 | 0.95 |
| Centroids (mean of training embeddings) | comparison only | 39 | 0.97 |
| SetFit (contrastive fine-tune + logistic regression) | C2–C4 | 38 | 0.94 |

**These numbers are inflated.** The training and dev examples were drafted by the same author (with an AI assistant, GAPS_AND_ADDITIONS.md L1), so they share style. They show that the pipeline works, not that it generalises. Real pages are tested in §4.4.

**Browser vs Python** (`ml/results/parity.json`, 20 inputs): after int8 quantisation the top category agrees on 20 of 20 for both SetFit and zero-shot. The largest probability difference is 0.09 for SetFit and 0.28 for zero-shot. Zero-shot's low temperature sharpens small cosine differences.

### 4.3 Policy model (OPP-115)

There are 12 held-out policies (491 segments), split by policy, and no test-set site was trained on. Thresholds were tuned on 12 other validation policies.

| Model | Macro-F1 | Micro-F1 |
|---|---|---|
| Fine-tuned MiniLM, lr 5e-5, 4 epochs | 0.28 | 0.48 |
| Fine-tuned MiniLM, lr 2e-4, 5 epochs | 0.49 | 0.60 |
| **Frozen MiniLM + logistic regression per label (shipped), fp32** | **0.65** | **0.69** |
| Same, with the int8 encoder the browser runs | 0.63 | 0.67 |

**Per label, shipped model (fp32):**

| Label | Precision | Recall | F1 | Test segments |
|---|---|---|---|---|
| First Party Collection/Use | 0.68 | 0.90 | 0.78 | 159 |
| Third Party Sharing/Collection | 0.69 | 0.73 | 0.71 | 111 |
| User Choice/Control | 0.53 | 0.76 | 0.62 | 46 |
| User Access, Edit and Deletion | 0.80 | 0.47 | 0.59 | 17 |
| Data Retention | 0.90 | 0.47 | 0.62 | 19 |
| Data Security | 0.87 | 0.81 | 0.84 | 16 |
| Policy Change | 0.93 | 0.72 | 0.81 | 18 |
| Do Not Track | 0.08 | 1.00 | 0.15 | 3 |
| International and Specific Audiences | 0.89 | 0.61 | 0.73 | 52 |
| Other | 0.71 | 0.57 | 0.63 | 136 |

**Third Party Sharing/Collection is the label the M1 rule depends on.** It has F1 0.71, so roughly one sharing segment in four is missed or mislabelled. M1 therefore under-fires more often than it over-fires, and its wording stays "possible mismatch".

**Finding: the planned fine-tune lost to a simpler model.** On CPU, with about 2,900 training segments, end-to-end fine-tuning underfit twice. A frozen encoder with linear heads was more accurate, trained in seconds, and let the extension reuse an encoder it already ships. We changed the design and kept the failed runs (GAPS_AND_ADDITIONS.md L16).

**Finding: int8 quantisation moves policy probabilities.** The parity check found per-label probability differences up to 0.32 against fp32 Python. 195 of 200 thresholded decisions still agree. Python running the same int8 file reproduced the gaps, so the cause is quantisation, not a JavaScript bug. The logistic-regression weights amplify small embedding errors. The as-shipped test score is 0.02 lower in macro-F1. Training the heads on int8 embeddings would remove the mismatch (future work).

### 4.4 Live sites (29 of the 30 Tranco sites)

*Pending (evaluation phase).* Site 2 (theguardian.com) is excluded from all automated scans at the team's request (see §6).

### 4.5 Comparison with the single rater's risk labels

*Pending (evaluation phase).* One team member rated each site's overall risk as low, medium or high before seeing any tool output (`eval/labels_abdul.csv`). These are overall risk ratings, not the category and per-permission labels the protocol describes. They are compared with the tool's level per configuration.

Inter-annotator agreement (Fleiss' kappa) cannot be computed with one rater; multi-rater labelling is listed as future work (§8).

### 4.6 Permission-state accuracy against Chrome's settings page

*Pending (manual team check)* for the live sites. On the controlled pages, the states shown matched Chromium exactly: "prompt" for page A on a fresh profile, and "denied" for page B after the auto-denied prompts.

### 4.7 Usability

*Pending (team).* Five participants; task sheet and questionnaire in [USABILITY_TEST.md](USABILITY_TEST.md).

## 5. Performance

*Pending: measured during the evaluation run.* This will cover model load time, scan time per page by configuration, and popup memory in Chrome's Task Manager.

## 6. Case study: a ClickFix attack that PermissionSpy cannot detect

### What happened

While one team member was browsing manually from test-set entry 2 (theguardian.com), a page showed a blocking overlay and placed a command on the clipboard. The command combined a `curl` download with a PowerShell script, fetched from a server whose IP address was written as a single decimal number instead of the usual dotted form. The overlay told the user to run it before they could continue. **They did not run it.** The full command and the server address are deliberately left out of this repository.

**We did not verify where the overlay came from.** We do not know whether it was served by the site itself, by a third-party advertisement or script on the page, by a redirect to another domain, by a look-alike domain, or by software already on the computer. The usual delivery routes for this technique are malicious ads and compromised third-party scripts. This report makes **no claim about the site's operator**. The site was removed from all automated scans and was not visited again.

### How ClickFix works

ClickFix is a social-engineering technique that has been widely reported since 2024:

1. The page shows something that looks like a CAPTCHA, an error or a "verify you are human" check, and blocks the content.
2. A script writes a command to the clipboard. Writing to the clipboard needs only a recent click (transient user activation), not a permission prompt.
3. The page tells the user to press a key combination such as Win + R (Run dialog) or to open a terminal, paste with Ctrl + V, and press Enter.
4. The command downloads and runs a payload (often an information stealer) using built-in tools such as `curl`, PowerShell or `mshta`. Obfuscation like a decimal IP address helps it slip past simple URL and IP pattern checks.

### Why PermissionSpy cannot detect it

| PermissionSpy looks at | ClickFix uses |
|---|---|
| Location, camera, microphone and notification APIs | None of them. Clipboard writing is not one of the four permissions and needs no prompt. |
| Permission states in Chrome's settings | No permission is ever granted. |
| Third-party domains contacted by the page | The lure may come from an ad network that is a normal, expected third party. The payload is downloaded later by PowerShell, outside the browser, so the browser never sees it. |
| Page category versus permissions | A news page that asks for nothing looks perfectly normal. |
| Privacy policy versus behaviour | Irrelevant: the attack is not data collection by the site. |

On every signal PermissionSpy measures, the page would most likely score **Low**. This is a false negative by design: the tool's model of harm is "a site gets access through browser permissions", and ClickFix moves the harmful step out of the browser and into the user's own hands.

### What would be needed

These are not implemented; they are listed as future work.

- **Hook clipboard writes.** Wrap `navigator.clipboard.writeText`, `document.execCommand('copy')` and the `copy` event, and warn when the copied text looks like a shell command (`powershell`, `-enc`, `curl … |`, `mshta`, `iex`, numeric IP hosts).
- **Accept the limits.** This would be a heuristic and easy to evade (e.g. by splitting or encoding the text). The real defence is user education ("no website ever needs you to paste a command into Run or a terminal") together with operating-system controls such as application control policies and PowerShell constrained language mode.

## 7. Limitations

- **Small test set.** 3 controlled pages and 29 live sites show prototype behaviour, not detection rates on the wider web.
- **Single rater.** The labels come from one person, so agreement cannot be measured and the "ground truth" is subjective.
- **Request hooks can be evaded** by a determined page (T1), and the hooks themselves are detectable (T2).
- **Legacy and hidden APIs are not covered:**
  - The legacy `navigator.getUserMedia` and `webkitGetUserMedia` are not wrapped.
  - Permission requests made by service workers or workers are not seen.
  - Cross-origin iframes behave differently under Permissions-Policy.
  - Third-party resources inside iframes are not listed (resource timing is per frame).
- **Resources loaded after the popup opens** need a rescan.
- **Tracker matching is domain-level** and misses path-only rules (finding 3).
- **The policy check is limited:**
  - It reads only same-site policies. Policies on other domains, JavaScript-rendered policies, PDFs, cookie walls and non-English policies are not checked.
  - OPP-115 is English and comes from an earlier era of policy writing.
- **Social-engineering attacks that use no browser permission**, such as ClickFix (§6), fake login pages and fake downloads, are invisible to this design.
- **Region and time dependence.** Live sites change by region, consent state and over time. Scans are therefore saved once and evaluated from the saved files.

## 8. Lessons learned and future work

1. **Least privilege applies to the security tool too.** Early detection forced broad content-script access. We chose it and documented it rather than hiding it; an `activeTab`-only mode is a reasonable alternative with weaker detection.
2. **Separate evidence from inference.** Keeping requested, granted and used apart, and labelling policy mismatches as "possible", made the reports both more honest and more useful.
3. **Rules are a strong, explainable baseline; ML earns its place only where rules are blind.** The ablation is the evidence for each layer.
4. **A permission-centric threat model has a blind spot for social engineering.** The ClickFix encounter (§6) is the clearest example: the most dangerous thing a page did during this project used no permission at all.

**Future work:**
- Multi-rater labelling with Fleiss' kappa, as planned in the proposal.
- Clipboard-write heuristics for ClickFix-style lures.
- Full EasyPrivacy filter syntax.
- An `activeTab`-only mode.
- Edge support.
- Policies hosted on other domains, using optional host permissions granted per site.
