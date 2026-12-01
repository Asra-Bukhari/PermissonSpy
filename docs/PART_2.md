# Part 2: The ML layer

This guide is for the team member presenting the machine-learning side of PermissionSpy: the three ML components, how they were trained, how they run inside the browser, and what they add over the rules. Numbers come from `ml/results/` and `eval/results/`. Quote them from there, not from memory.

## 1. The one-minute version

The rules from Part 1 can say "this page asked for the microphone without a click". They cannot say "a recipe blog has no reason to use a microphone". The ML layer adds that judgment, plus two more:

| Layer | Question | Model | Max points |
|---|---|---|---|
| 1. Necessity | Does this permission fit this kind of site? | MiniLM sentence embeddings + zero-shot or SetFit classifier over 10 categories, then an expectation table | 25 |
| 2. Policy check | Does the privacy policy match what the page did? | Frozen MiniLM embeddings + one logistic regression per OPP-115 data-practice label (10), plus claim rules | 15 |
| 3. Personal baseline (stretch, opt-in) | Is this site unusual *for this user*? | Isolation Forest written in JavaScript | 10 |

Everything runs **in the browser**. The two encoders (base MiniLM and the SetFit-tuned MiniLM) are exported to int8 ONNX (about 23 MB each) and run with transformers.js on ONNX Runtime's WebAssembly backend. There is no server, and `allowRemoteModels = false`.

## 2. Files to know

| File | What it does |
|---|---|
| [ml/data/categories_train.csv](../ml/data/categories_train.csv), [categories_dev.csv](../ml/data/categories_dev.csv) | 16 training and 4 dev examples per category (AI-drafted; the team must review them) |
| [extension/data/expectation-table.json](../extension/data/expectation-table.json) | Expected (2) / Plausible (1) / Unlikely (0) for each category × permission |
| [ml/scripts/train_category.py](../ml/scripts/train_category.py) | Zero-shot, centroids and SetFit; dev metrics |
| [ml/scripts/prepare_opp115.py](../ml/scripts/prepare_opp115.py) | OPP-115 → segment table, majority-vote labels, split by policy |
| [ml/scripts/train_policy_head.py](../ml/scripts/train_policy_head.py) | Trains the shipped policy model (logistic regressions on frozen MiniLM embeddings); per-label thresholds; test metrics in fp32 and as shipped (int8) |
| [ml/scripts/train_policy.py](../ml/scripts/train_policy.py) | The fine-tune experiment that was **not** shipped (kept so the comparison can be rerun) |
| [ml/scripts/export_onnx.py](../ml/scripts/export_onnx.py) | ONNX export, int8 quantisation, SHA-256 hashes |
| [ml/scripts/parity.mjs](../ml/scripts/parity.mjs) | Checks the JavaScript (int8) outputs against Python (fp32) |
| [extension/src/engine/necessity.js](../extension/src/engine/necessity.js) | The gap formula and reason text |
| [extension/src/engine/policy.js](../extension/src/engine/policy.js) | Claims and mismatch rules M1–M3 |
| [extension/src/engine/anomaly.js](../extension/src/engine/anomaly.js) | Isolation Forest |
| [extension/src/ml/](../extension/src/ml/) | Model loading (`runtime.js`), classifier, policy model, layers |

## 3. Layer 1: necessity

### 3.1 Sentence embeddings

**all-MiniLM-L6-v2** is a small transformer (6 layers, 22M parameters, distilled from a larger model; Wang et al., 2020). It turns a text into a 384-number vector so that texts with similar meaning get nearby vectors. We feed it: `title. description. first 500 characters of the page`.

### 3.2 Three ways to pick a category

1. **Zero-shot (config C1).** Write one sentence per category, for example "A weather forecast website with temperature, rain…". Embed it, then pick the category whose sentence is closest to the page by cosine similarity. A softmax with temperature *T* turns similarities into probabilities; *T* was chosen on the dev set. No training examples are used.
2. **Centroids (offline comparison only).** Average the embeddings of each category's 16 examples and pick the nearest average.
3. **SetFit (configs C2–C4)** (Tunstall et al., 2022).
   - First, *fine-tune the encoder contrastively*. Make pairs from the examples, with 20 positive and 20 negative pairs per example. Train so that same-category pairs move closer together and different-category pairs move apart.
   - Then fit a logistic-regression head on the tuned embeddings.
   - This works well with very few examples. The head is exported as plain JSON and computed in JavaScript.

### 3.3 From category to points

Each category has an expectation per permission (2 / 1 / 0). For a permission *p* that the page requested or has been granted:

```
gap_p = Σ_c P(c) · (2 − e[c][p]) / 2
```

- A recipe blog that is 100% sure and asks for the microphone gets gap = 1.0, worth **12.5 points**.
- A video-call site that asks for the camera gets gap = 0, worth **0 points**.
- If the top category is below 40% confident, or the page has under 50 characters of text (login walls), the points are halved and the reason says so.

The reason always shows the confidence: "This looks like a blog, recipe or general information site (64% confidence). Microphone access is rarely needed by this type of site."

## 4. Layer 2: privacy policy versus behaviour

### 4.1 OPP-115

OPP-115 (Wilson et al., ACL 2016) contains **115 real website privacy policies**. Trained annotators split each one into segments and labelled every segment with data practices from 10 categories, such as *First Party Collection/Use*, *Third Party Sharing/Collection* and *Data Retention*. Three annotators worked on each policy.

Our choices (see GAPS_AND_ADDITIONS.md L13–L14):

- **Labels by majority vote.** A segment gets a category when at least 2 of its 3 annotators gave it. 3,769 segments in total.
- **Split by policy, not by segment:** 91 / 12 / 12 policies. Segments from one policy share wording, so a random segment split would leak and inflate scores.
- **No training on test sites.** amazon.com, reddit.com and bankofamerica.com appear in both OPP-115 and our test set, so they are forced into the OPP-115 test split.

### 4.2 The model, and why it is not the one the proposal planned

The task is **multi-label**: a segment can be about several practices. The proposal planned to fine-tune MiniLM end to end with a 10-output head (sigmoid per output, binary cross-entropy). We tried that twice on CPU and kept every result:

| Approach | Test macro-F1 | Test micro-F1 | Notes |
|---|---|---|---|
| Fine-tune, lr 5e-5, 4 epochs | 0.28 | 0.48 | Underfit: loss flattened; it learned little beyond label frequency |
| Fine-tune, lr 2e-4, 5 epochs | 0.49 | 0.60 | Still improving when it stopped; about 1.5 h per run on CPU |
| **Frozen MiniLM + logistic regression per label (shipped)** | **0.65** | **0.69** | Seconds to train |
| Same, with the int8 encoder the browser runs | 0.63 | 0.67 | The number that describes the extension |

**What ships:** each segment is embedded with the **base MiniLM the extension already bundles** for zero-shot. Ten logistic regressions (one per label, `class_weight=balanced`) each give a probability. Then **one decision threshold per label** is chosen on the validation policies to maximise F1, because rare labels need lower thresholds. The weights are a 79 KB JSON file (`policy-head.json`), so no third 23 MB model ships.

Why the frozen model wins here: with about 2,900 training segments, a CPU budget and few epochs, a fine-tune has to move 22 million weights, while logistic regression fits 385 numbers per label on embeddings that already separate topics well. A GPU and a learning-rate search could change the result; we list it as future work.

The weak label is *Do Not Track* (F1 0.15). It has 3 test segments, so the number is mostly noise.

### 4.3 From labels to claims to mismatches

The model says what a segment is *about*. Simple rules read *what it says*:

- **No-sharing claim:** a segment labelled *Third Party Sharing* that matches "do not / will not / never sell, share, disclose…".
- **Mentions a topic:** regexes for location, camera/microphone and notifications.

| Rule | Fires when | Points |
|---|---|---|
| M1 | No-sharing claim **and** ≥ 3 known tracker domains observed | 10 |
| M2 | Location / camera / microphone requested or granted, and the policy never mentions it | 5 each |
| M3 | No privacy-policy link on the page | 3 |

Every mismatch is worded "Possible mismatch". The policy is fetched only when the user opens the popup, only from the same site, and without cookies.

## 5. Layer 3: personal baseline (stretch)

When the user opts in, the extension stores **hostname + 6 counts** per page:

- third-party domains;
- trackers;
- permissions granted;
- permissions requested;
- requests without a click;
- HTTPS.

It keeps at most 500 pages, and there is a Clear button.

From 50 pages onwards, an **Isolation Forest** (Liu et al., 2008) is fitted when the popup opens:

- It builds 100 random trees, each splitting on a random feature at a random value.
- Unusual points are isolated in fewer splits, so a short average path means "anomalous".
- The threshold is the 95th percentile of the user's own pages.
- The reason names the feature furthest from the user's median.

**Known limitation (finding 6):** splits are drawn only inside the observed range. A page with far more trackers than ever seen scores the same as the busiest page already in the baseline. We found this through a unit test and kept the test as documentation.

In the evaluation the browser profile is fresh, so C4 is in cold start and equals C3. The forest is tested on synthetic data instead.

## 6. Running ML inside an MV3 extension

- **Where inference runs.** Service workers have no DOM, so inference runs in the **popup** page.
- **No remote code.** Everything is bundled: models in `extension/models/`, ONNX Runtime's WASM in `dist/wasm/`.
- **CSP.** The extension-page CSP needs `'wasm-unsafe-eval'` to compile WebAssembly; it still forbids `eval` and inline script.
- **Threads.** `numThreads = 1`, because multi-threaded WASM needs cross-origin isolation, which extension pages don't have.
- **Integrity.** Model files are hashed in `extension/models/SHA256SUMS` and stored byte-for-byte in git (`-text`), so the hashes stay valid.
- **Size.** int8 dynamic quantisation cuts each encoder from about 90 MB to 23 MB. `parity.mjs` compares the browser runtime's outputs with fp32 Python on 20 inputs per model. The category argmax agrees 20/20 for SetFit and zero-shot. For the policy check, 195 of 200 thresholded decisions agree, but individual probabilities differ by up to 0.32. We checked that this is quantisation error, not a bug: Python running the same int8 file shows the same gaps, and every reference segment is under the 256-token limit. That is why the int8 test score (0.63) is reported next to the fp32 one (0.65).

## 7. Results to quote

Fill these from the generated files:

| Measure | Source |
|---|---|
| Category dev accuracy: zero-shot / centroids / SetFit | `ml/results/category_metrics.json` |
| Policy per-label P / R / F1 on 12 held-out policies | `ml/results/policy_metrics.json` |
| JS vs Python parity | `ml/results/parity.json` |
| Controlled pages under C0–C4 | `eval/results/ablation.md` |
| Category agreement on live sites | `eval/results/ablation.md` |

**Be careful with the dev-set numbers.** They are near 100% because the same author wrote both the training and dev examples. They show the pipeline works, not that it generalises. The live sites are the real test.

## 8. Likely examiner questions

**Why not use a large language model?**
It would need a server, which breaks "local-only" and sends browsing data away, or a multi-gigabyte download. MiniLM is 23 MB, runs in about a second in the popup, and is explainable through categories and labels.

**Why three category methods?**
To show what each step buys, which is what the ablation table answers. Zero-shot needs no data; SetFit needs 16 examples per class.

**Isn't 16 examples per class too few?**
For training a classifier from scratch, yes. SetFit starts from a pre-trained encoder, and contrastive pairs multiply the signal (160 examples give 6,400 pairs). The honest answer is still that the live-site results are what count.

**Why split OPP-115 by policy?**
Segments from the same policy share boilerplate. A random segment split would put near-duplicates in both train and test and overstate F1.

**Why per-label thresholds?**
Labels such as *Do Not Track* or *Data Retention* are rare. With a fixed 0.5 threshold the model may never predict them. Thresholds tuned on validation (not test) policies fix this without leaking test information.

**Can a website fool the models?**
Yes, with hidden keyword text or carefully worded policies. That is why each ML part is capped (25, 15 and 10 points), confidence is always shown, and model output never changes a permission.

**Why is "possible mismatch" not proof?**
The model can mislabel a segment, the regex can miss a phrasing, the policy might be outdated, and a tracker domain might serve a harmless script. The tool reports evidence; a human judges intent.

**What data did you collect?**
None from users. We used a pre-trained model, the public OPP-115 corpus (research licence; not redistributed) and examples we wrote ourselves.
