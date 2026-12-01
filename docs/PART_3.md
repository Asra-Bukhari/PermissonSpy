# Part 3: Evaluation and documentation

This guide is for the team member presenting how PermissionSpy was evaluated, what the results mean and what they don't, and the security analysis. Quote numbers from [eval/results/ablation.md](../eval/results/ablation.md), [ml/results/](../ml/results/) and [SECURITY_ANALYSIS.md](SECURITY_ANALYSIS.md).

## 1. The one-minute version

We asked one question: **does each ML layer add something over the rules, and where does the tool fail?**

To answer it:

- **The same evidence goes into every configuration.** Each page is scanned once, and all five configurations (C0 rules only … C4 with the personal baseline) score that identical scan.
- **The test pages fall into two groups:**
  - **3 controlled pages**, where the right answer is known by construction;
  - **29 public sites** from the Tranco list. One of the 30 was excluded after a real attack (see §5). 28 could be scanned, and 19 of those returned their real homepage rather than a bot check.
- **The live sites are compared with one team member's risk ratings,** which were made before anyone saw the tool's output.
- **Failures are reported alongside successes.**

## 2. Files to know

| File | What it is |
|---|---|
| [eval/sites.csv](../eval/sites.csv) | The fixed 30-site list, with Tranco rank, list ID and date |
| [eval/labels_abdul.csv](../eval/labels_abdul.csv) | One rater's low / medium / high risk per site |
| [eval/controlled_pages/](../eval/controlled_pages/) | Pages A, B, C and the localhost server |
| [extension/scripts/run-scans.mjs](../extension/scripts/run-scans.mjs) | Playwright runner: loads the extension, visits each site, runs C0–C4, saves JSON |
| [eval/scans/](../eval/scans/) | One JSON file per site: the evidence and every configuration's score and reasons |
| [eval/ablation.py](../eval/ablation.py) | Reads only the saved files and writes `eval/results/ablation.md` / `.json` |
| [docs/USABILITY_TEST.md](USABILITY_TEST.md) | Task sheet and questionnaire for the 5-person check |

## 3. How the evaluation works

### 3.1 Controlled pages: truth by construction

| Page | Built to | Expected |
|---|---|---|
| A | Plain history article, one first-party script, honest policy | Low |
| B | Recipe blog that asks for location, microphone and notifications at load with no click; its policy never mentions location or the microphone | High |
| C | Sleep-tips article loading 4 analytics libraries and 5 CDN assets; policy says "we do not share your data with third parties" | Medium or High |

These pages test whether each layer does its job:

- **B needs the necessity layer.** Rules alone stop at the 50-point cap, which is Medium.
- **C needs the policy layer.** Only M1 can connect "we do not share" with the trackers on the page.

### 3.2 Live sites

The 30 English homepages were chosen as 3 per category from the Tranco top-1M list (ID N2V3W, 1 Dec 2026) and fixed before any scan.

- The runner uses a fresh Chromium profile, never clicks cookie banners, and waits a fixed 6 seconds per page.
- theguardian.com (site 2) is never visited: it is marked excluded in `sites.csv` and is also blocked at the network level inside the runner.

### 3.3 Measures

| Question | Measure |
|---|---|
| Do the layers fix the known cases? | Controlled pages correct, per configuration (of 3) |
| How noisy is it on ordinary sites? | Live sites rated Medium or High, per configuration |
| Does it agree with a human? | Exact level match with the rater, **linear-weighted Cohen's kappa** (tool vs rater), and precision / recall / F1 for "flagged" (Medium or High) with bootstrap 95% confidence intervals |
| Does the category model work on real pages? | Top-1 category vs the *proposed* category in `sites.csv` |
| Does the policy model work? | Per-label F1 on 12 held-out OPP-115 policies |
| Is it fast enough? | Collect time, per-configuration time, model load time |

### 3.4 Why no Fleiss' kappa

The proposal planned three independent raters and **Fleiss' kappa**, which measures how much several people agree beyond chance. Only one member rated the sites, so inter-rater agreement cannot be computed. We say so openly, list multi-rater labelling as future work, and instead report agreement between *the tool* and *the one rater*, using Cohen's weighted kappa.

### 3.5 Honesty rules we followed

- **Training data never overlaps the test set.** No category example comes from a test site. The OPP-115 policies of amazon.com, reddit.com and bankofamerica.com, which are also test sites, were kept out of policy training.
- **Tuning happens on dev data.** Thresholds and temperatures were tuned on dev or validation data, not on the test set.
- **Small numbers are reported as counts.** We write "14 of 19", add confidence intervals, and make no significance claims.
- **Blocked pages are reported, not hidden.** Pages that served a bot check are flagged from their title and text, never from their score, and every table is given with and without them.
- **Failures are documented,** including failed experiments: two policy fine-tunes (macro-F1 0.28 and 0.49) lost to a simpler frozen-embedding model (0.65), and we kept all their metrics.

## 4. Reading the results

Open `eval/results/ablation.md` and walk through it in this order:

1. **Controlled pages row by configuration.** Show how each layer fixes one page.
2. **Medium-or-High count on live sites.** More flags is not automatically better: a flag is useful only if it is justified.
3. **Agreement with the rater.** Kappa near 0 means chance-level agreement; above 0.4 is moderate. In our run the tool rated every live site Low, so kappa is exactly 0. That says "the tool never flagged a site", not "the tool is random". With one rater and 19 usable sites, the confidence interval is wide.
4. **Per-site table.** Walk through the three failure cases in SECURITY_ANALYSIS.md §4.6:
   - allrecipes.com: a Cloudflare check replaced the page;
   - zoom.us and wikipedia.org: the wrong policy link was picked;
   - wunderground.com: 38 third parties and 10 trackers, but capped at 25, Low.

### 4.1 The headline results

| Result | Value |
|---|---|
| Controlled pages correct | C0 1 of 3 → C1 2 of 3 → C3 3 of 3 |
| Live sites rated Medium or High | 0 of 28, every configuration |
| Live homepages that requested any permission | 0 of 28 |
| Bot check or error page instead of the homepage | 9 of 28 |
| Policy actually checked | 8 of 28 (21 had a link) |
| Exact match with the rater (valid pages) | 14 of 19, all of them "Low" |
| Category agrees with the proposed category (valid pages) | SetFit 17 of 19, zero-shot 16 of 19 |
| Policy model test macro-F1 | 0.65 (0.63 as shipped in int8) |

**How to say it in one sentence:** on the pages built to test them, each layer does its job. On real homepages, which request no permissions on load, the tool reports trackers but never leaves Low, because tracker points are capped below Medium.

## 5. The security analysis in brief

[SECURITY_ANALYSIS.md](SECURITY_ANALYSIS.md) contains:

- **Threat model (T1–T10):** page forging hook messages, extension detection, broad content-script access, XSS into the popup, adversarial text, the policy fetch, local history, supply chain, worker messages, and false positives and negatives.
- **Findings,** for example:
  - requested ≠ granted;
  - rules cannot express necessity;
  - domain-level tracker matching misses big names;
  - the Isolation Forest range blind spot.
- **The ClickFix case study.** A team member hit a real "paste this command" attack while browsing. PermissionSpy would score that page Low, because the attack uses no browser permission. It works by social engineering, through the clipboard and the Run dialog.
- **Limitations, and lessons learned.**

## 6. Likely examiner questions

**Is 29 sites enough?**
Enough to show prototype behaviour and failure modes, not to estimate detection rates on the web. We say so in the report. In practice only 19 gave a usable homepage.

**Every live site scored Low. Doesn't that mean the tool is useless?**
It means homepages don't ask for permissions on load, and the guide's weights cap tracker points at 25, below Medium. The controlled pages show that the tool does flag what it was designed to flag. We report the cap as a finding instead of raising weights after seeing the test results, because that would be tuning on the test set.

**Why didn't you get past the bot checks?**
That would be evading a site's security control, and it would change what is being measured. We detect the blocked pages and report results with and without them.

**Why didn't you use the fine-tuned policy model from the proposal?**
Two CPU fine-tunes scored macro-F1 0.28 and 0.49 on held-out policies. Frozen MiniLM embeddings with logistic regression scored 0.65 and needed no extra 23 MB model. All runs are kept in `ml/results/`.

**Your labels come from one person. Why trust them?**
We don't treat them as ground truth. We report agreement *with that rater*, list multi-rater labelling with Fleiss' kappa as future work, and rely on the controlled pages for cases where the truth is known.

**Why weighted kappa?**
The levels are ordered. Calling a High site Medium is a smaller error than calling it Low; linear weights credit near-misses.

**How did you avoid tuning on the test set?**
All thresholds come from dev or validation data. The code that produced the results is committed before the results, and the ablation reads only saved scans.

**Why did you exclude a site?**
A team member met a ClickFix lure while browsing it manually. We could not tell whether it came from the site, an ad or something else, so we stopped visiting it. We did not accuse the site. The runner blocks it at the network level.

**Why is C4 the same as C3?**
The personal baseline needs at least 50 of *one user's* pages. A fresh evaluation profile has none, so C4 is in cold start. The forest is tested separately on synthetic data.

**Could the scan itself be risky?**
The runner only loads homepages in a throwaway profile, never types or clicks, and blocks the excluded domain.

## 7. Documentation map

| Deliverable | File |
|---|---|
| Source code | `extension/`, `ml/`, `eval/` |
| Setup and run instructions | [README.md](../README.md) |
| Architecture | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Security analysis (findings, results, performance, lessons) | [SECURITY_ANALYSIS.md](SECURITY_ANALYSIS.md) |
| Decisions beyond the proposal | [GAPS_AND_ADDITIONS.md](GAPS_AND_ADDITIONS.md) |
| Usability test materials | [USABILITY_TEST.md](USABILITY_TEST.md) |
| Study guides | PART_1.md, PART_2.md, PART_3.md |

Still to do by the team: contribution statements, usability results, the course Google Sheet, and the Classroom upload.
