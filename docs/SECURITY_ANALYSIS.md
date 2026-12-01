# PermissionSpy security analysis

This document covers:

- the threat model for the extension itself;
- findings from building and testing it;
- the evaluation results, ablation and performance;
- a real-world attack the tool cannot detect;
- limitations and lessons learned.

> **Status.** All measured results are filled in from the evaluation run of 2 Dec 2026. Sections marked *pending* need work only the team can do: the usability test (§4.8) and the manual permission-state check on live sites (§4.7). Numbers are filled in only once measured. Nothing in this document is estimated or invented.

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
7. **On ordinary homepages, the score is driven by trackers and capped below Medium.** No homepage in the evaluation requested a permission. The tracker rules cap at 25 points, below Medium (30). Without a permission request or a policy mismatch, every live site scored Low (§4.4). This follows from the guide's weights and the "permissions first" design. Raising tracker weights would flag most news and weather sites, so we report it rather than retune on the test set.
8. **Automated evaluation of real sites is fragile.** 9 of 28 reachable sites returned a bot check, an access-denied page or an error page to headless Chromium, and one site did not resolve on the test network. Any automated scan of the web has to detect and report this. Otherwise it silently scores challenge pages instead of sites.
9. **Zero-shot confidence does not transfer from the dev set to real pages.** A temperature tuned on clean examples made zero-shot confidently wrong on real homepages (bbc.com as streaming at 0.97). SetFit was right more often and less sure when wrong, which matters because low confidence halves the necessity points.
10. **The policy check reaches few real policies.** 21 of 28 pages linked a policy, but only 8 could be fetched and read under the same-site, no-cookie rule. The rest were on other domains, blocked by CORS, rendered by JavaScript, or the wrong page was linked. The privacy-preserving fetch rule has a direct cost in coverage.
11. **The planned fine-tune lost to a simpler model, and int8 quantisation shifts probabilities** (§4.3). Both were found only because we measured against a baseline and checked parity, instead of trusting the training loss.

## 4. Results

### 4.1 Controlled pages (truth known by construction)

Measured by `node scripts/run-scans.mjs` and `npm run e2e` (Playwright, Chromium, headless; prompts auto-denied). The e2e test asserts these levels.

| Page | Expected | C0 Rules only | C1 Zero-shot | C2 SetFit | C3 + policy | C4 + baseline |
|---|---|---|---|---|---|---|
| A: Informational | Low | **0 Low** ✔ | 0 Low ✔ | 0 Low ✔ | 0 Low ✔ | 0 Low ✔ |
| B: Over-permissioned recipe blog | High | 50 Medium ✘ | **75 High** ✔ | 75 High ✔ | 85 High ✔ | 85 High ✔ |
| C: Third-party heavy, "no sharing" policy | Medium or High | 21 Low ✘ | 21 Low ✘ | 21 Low ✘ | **31 Medium** ✔ | 31 Medium ✔ |
| **Correct** | | **1 of 3** | 2 of 3 | 2 of 3 | **3 of 3** | 3 of 3 |

Each layer fixes the page it was designed for:

- **Necessity (C1) fixes page B.** Rules stop at their 50-point cap. The category model calls the page a recipe/blog site and adds 25 points because location and microphone are rarely needed there.
- **The policy check (C3) fixes page C.** M1 connects the policy's "we do not sell or share your personal information" with the 4 tracker domains on the page (+10). For page B it adds M2: the policy never mentions location or the microphone (+10).
- **C4 equals C3** because the evaluation profile has no personal baseline (cold start, by design).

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

### 4.4 Live sites (28 of the 30 Tranco sites)

Run on 2 Dec 2026 from Lahore, Pakistan, with headless Chromium and a fresh profile. Cookie banners were never clicked and each page settled for 6 s. Full tables are in [eval/results/ablation.md](../eval/results/ablation.md), and the raw evidence for each site in `eval/scans/`.

- **Site 2 (theguardian.com)** was excluded and never visited (§6).
- **Site 9 (tumblr.com)** could not be scanned. The local DNS resolver refused to resolve it ("Query refused"), most likely network-level blocking. We did not try to get around this.
- **9 of the remaining 28 sites served a bot check, an access-denied page or an error page instead of their homepage:**

  | Response | Sites |
  |---|---|
  | Cloudflare "Just a moment…" check | apnews.com, britannica.com, allrecipes.com, medium.com |
  | "Prove your humanity" page | reddit.com |
  | "Access Denied" | bankofamerica.com, accuweather.com |
  | Error page | ebay.com |
  | No visible text | paypal.com |

  `ablation.py` flags these from the captured title and text, never from the score, and reports a "valid" subset of **19 sites**. We did not try to get past bot protection: that would be evasion, and it would change what is being measured.

**What the tool saw on the live sites:**

| Measure | Result |
|---|---|
| Sites whose homepage requested any of the four permissions | **0 of 28** |
| Sites rated Medium or High, every configuration | **0 of 28** |
| Highest live score | 25 (bbc.com, soundcloud.com, wise.com, bbcgoodfood.com, weather.com, wunderground.com) |
| Third-party domains per page, median | 4 (max 42, weather.com) |
| EasyPrivacy tracker domains per page, median | 1 (max 12) |
| Privacy-policy link found | 21 of 28 |
| Policy actually checked (C3) | 8 of 28 |

**Why no live site leaves Low.** None of the homepages asked for a permission, which is plausible: sites usually ask after a click, on a specific page such as a store locator or a call. Without a permission request, only the tracker rules and the policy rules can add points. The tracker rules R4a + R4b are capped at 10 + 15 = 25, below the Medium threshold of 30. A tracker-heavy homepage can therefore reach Medium only if M1 also fires. M1 needs the policy to be fetched *and* to contain a no-sharing claim. The weights come from the implementation guide, and we did not retune them on the test sites (finding 7).

**Policy check outcome (C3), 28 sites:**

| Outcome | Sites |
|---|---|
| Checked | 8 |
| No policy link found | 7 (5 of them blocked pages; also openstreetmap.org and twitch.tv) |
| Policy hosted on another site (not fetched by design) | 5 (wikipedia.org, wunderground.com, and three Cloudflare challenge pages that link Cloudflare's policy) |
| Could not be downloaded (CORS on a subdomain, or HTTP error) | 5 |
| No readable text (JavaScript-rendered) or unreadable | 3 |

**Category model on real pages.** The top category is compared with the *proposed* category in `sites.csv`. These are not team gold labels.

| Model | Agrees, all 28 | Agrees, 19 valid | Below 0.4 confidence (valid) |
|---|---|---|---|
| Zero-shot (C1) | 21 | 16 | 0 |
| SetFit (C2–C4) | 22 | 17 | 7 |

**Zero-shot is confidently wrong.** It called bbc.com "Streaming and entertainment" (0.97), pinterest.com "Blogs/recipes" (1.00) and wikipedia.org "News and media" (0.91). Its temperature (0.02) was tuned on the clean dev set, so it is far too sharp on real, noisy homepage text. SetFit was right more often, and when it was unsure it said so: 7 of 19 valid pages fell below 0.4 confidence, which halves the necessity points (finding 9).

### 4.5 Comparison with the single rater's risk labels

One team member rated each site's overall risk before seeing any tool output (`eval/labels_abdul.csv`). With every live site scored Low, every configuration gives the same comparison:

| Subset | Exact match | Tool Low, rater Medium | Tool Low, rater High | Flagged recall | Weighted kappa |
|---|---|---|---|---|---|
| All 28 scanned | 17 of 28 (bootstrap 95% CI 43–79%) | 10 | 1 | 0 of 11 | 0.0 |
| 19 valid homepages | 14 of 19 | 5 | 0 | 0 of 5 | 0.0 |

- **Kappa is 0 by construction** when one side gives every site the same level, so it says nothing more than "the tool never flagged a site".
- **All matches are sites both called Low.**
- **The 5 valid sites the rater called Medium** were whereby.com, openstreetmap.org, booking.com, khanacademy.org and wunderground.com:
  - **whereby.com and openstreetmap.org** are sites where camera, microphone or location fit the service, so the rater may have been rating *potential* access. The tool scores only what a homepage does on load.
  - **booking.com and wunderground.com** are tracker-heavy: 16 third parties / 3 trackers and 38 / 10. Both hit the tracker cap (finding 7).
- **The rater's only High (allrecipes.com) was a blocked page,** so it says nothing about the tool.

Read together, the rater and the tool measure different things. The rater judged a site's overall reputation and potential. The tool scores evidence from one homepage load. With one rater and 19 usable sites, no statistical claim is possible. Multi-rater labelling with Fleiss' kappa remains future work.

### 4.6 Three real failure cases

1. **Bot protection replaced the page (allrecipes.com).** The scan captured a Cloudflare "Just a moment…" page with no text. The rater called the site High; the tool scored 4, Low. SetFit could only guess "Blogs/recipes" at 0.17 confidence. The score describes the challenge page, not the site. A real user who passes the check would see the real page, but our automated run could not.
2. **The wrong policy was picked.** On zoom.us the link heuristic chose an AI-assistant "privacy and security" page instead of the privacy statement. On wikipedia.org it chose the donor privacy policy. On the challenge pages it chose Cloudflare's own policy, which the popup correctly refused to fetch as cross-site. The first link whose text says "privacy" is not always *the* privacy policy.
3. **A tracker-heavy page stays Low (wunderground.com).** 38 third-party domains, 10 on EasyPrivacy, and a policy hosted on weather.com (another site, so not checked). The rules add 25, the necessity layer adds nothing because no permission was requested, and the policy check cannot run. The result is 25, Low, against the rater's Medium. Most users would call this page "a lot of tracking", and the tool shows that in its reasons, but the level does not change.

### 4.7 Permission-state accuracy against Chrome's settings page

*Pending (manual team check)* for the live sites. On the controlled pages, the states shown matched Chromium exactly: "prompt" for page A on a fresh profile, and "denied" for page B after the auto-denied prompts.

### 4.8 Usability

*Pending (team).* Five participants; task sheet and questionnaire in [USABILITY_TEST.md](USABILITY_TEST.md).

## 5. Performance

Measured in the evaluation run on 31 pages (28 live + 3 controlled), on a Windows 11 laptop's CPU in headless Chromium, with `numThreads = 1`. Times are wall-clock in the popup.

| Step | Median | 90th percentile | Max |
|---|---|---|---|
| Collect evidence from the tab | 39 ms | 73 ms | 149 ms |
| C0 rules | < 1 ms | < 1 ms | 1 ms |
| C1 zero-shot (embed page text + 10 descriptions) | 1,029 ms | 1,475 ms | 1,773 ms |
| C2 SetFit (embed page text) | 339 ms | 527 ms | 739 ms |
| C3 policy check (fetch + embed up to 80 segments) | 319 ms | 8,096 ms | 11,260 ms |
| C4 (policy reused from cache) | 98 ms | 156 ms | 251 ms |
| Model load: base MiniLM / SetFit MiniLM | 696 ms / 231 ms | 1,043 ms / 375 ms | 1,182 ms / 482 ms |
| JS heap in the popup | 62 MB | 65 MB | 66 MB |

- **The policy check dominates.** It costs little when there is no policy to read. A long policy (80 segments) takes 8–11 s on CPU, which is why the popup shows a progress bar and caches the result per policy URL for 24 hours. C4 shows the cached cost.
- **Model loads are a one-off per popup open.** Configuration timings above exclude them.
- **Size:** the built extension is 74 MB:
  - two int8 encoders, 23 MB each;
  - the ONNX Runtime WASM file, 26 MB (only the variant the popup loads is shipped);
  - the policy head, 80 KB;
  - the SetFit head, 84 KB.

  Dropping the planned fine-tuned policy encoder saved a further 23 MB.
- **Page impact:** the hooks wrap three API calls and do nothing until one is called. We did not measure page-load overhead separately; it is listed as future work.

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

- **Small test set.** 3 controlled pages and 28 scanned live sites, of which 19 gave a usable homepage, show prototype behaviour, not detection rates on the wider web.
- **Homepages only.** Sites usually ask for permissions on inner pages after a click (store locators, calls, maps). The evaluation never interacted, so it saw no live permission request.
- **Bot protection.** Headless Chromium was blocked on 9 of 28 sites (finding 8).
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
4. **Measure against a simple baseline before trusting a complex model.** The fine-tuned policy model looked like the obvious choice. A frozen-embedding baseline beat it, and the comparison took minutes.
5. **Check what the scanner actually saw.** A third of the live scans captured bot checks. Without looking at titles and text, the evaluation would have reported scores for challenge pages as if they were sites.
6. **A permission-centric threat model has a blind spot for social engineering.** The ClickFix encounter (§6) is the clearest example: the most dangerous thing a page did during this project used no permission at all.

**Future work:**
- Multi-rater labelling with Fleiss' kappa, as planned in the proposal.
- A larger evaluation that visits inner pages and performs scripted clicks, run headed, with challenge pages detected and reported.
- Train the policy heads on int8 embeddings; try a GPU fine-tune with a learning-rate search.
- Tune the zero-shot temperature on real page text, not on clean examples.
- A better policy-link heuristic (prefer the footer link titled "Privacy Policy" or "Privacy Notice").
- Measure page-load overhead of the hooks.
- Clipboard-write heuristics for ClickFix-style lures.
- Full EasyPrivacy filter syntax.
- An `activeTab`-only mode.
- Edge support.
- Policies hosted on other domains, using optional host permissions granted per site.
