"""Train the shipped policy model (ML layer 2): frozen all-MiniLM-L6-v2 sentence embeddings plus
one logistic regression per OPP-115 data-practice label (multi-label, one-vs-rest).

Why not a fine-tuned MiniLM: two full fine-tunes on CPU (train_policy.py) scored lower on the
held-out policies (macro-F1 0.28 and 0.49) than this frozen-embedding model. It also lets the
extension reuse the base MiniLM it already bundles for zero-shot, so no third encoder ships.

Input:  ml/data/opp115_segments.csv   (from prepare_opp115.py; split assigned BY POLICY)
Output: extension/models/policy-head.json   weights, intercepts, per-label thresholds
        ml/results/policy_metrics.json      per-label precision/recall/F1 on the 12 test policies,
                                            for fp32 embeddings and, if the bundled int8 ONNX
                                            encoder exists, for the embeddings the browser computes
        ml/results/policy_reference.json    Python probabilities for 20 test segments (parity check)

Thresholds are tuned per label on the 12 validation policies, never on the test policies.
Usage: python ml/scripts/train_policy_head.py
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sentence_transformers import SentenceTransformer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, precision_recall_fscore_support

ROOT = Path(__file__).resolve().parents[2]
MODEL = "sentence-transformers/all-MiniLM-L6-v2"
LABELS = ["First Party Collection/Use", "Third Party Sharing/Collection", "User Choice/Control",
          "User Access, Edit and Deletion", "Data Retention", "Data Security", "Policy Change",
          "Do Not Track", "International and Specific Audiences", "Other"]

df = pd.read_csv(ROOT / "ml" / "data" / "opp115_segments.csv")
enc = SentenceTransformer(MODEL)          # max_seq_length 256; the bundled tokenizer matches
X = {s: enc.encode(df[df.split == s].text.tolist(), normalize_embeddings=True, batch_size=64, show_progress_bar=False) for s in ["train", "val", "test"]}
Y = {s: df[df.split == s][LABELS].values for s in ["train", "val", "test"]}

grid = np.round(np.arange(0.05, 0.96, 0.05), 2)
clfs, th = [], []
for k in range(len(LABELS)):
    clf = LogisticRegression(max_iter=3000, class_weight="balanced", C=4.0).fit(X["train"], Y["train"][:, k])
    v = clf.predict_proba(X["val"])[:, 1]
    th.append(float(grid[int(np.argmax([f1_score(Y["val"][:, k], v >= g, zero_division=0) for g in grid]))]))
    clfs.append(clf)

def predict(Xs, thresholds):
    P = np.stack([c.predict_proba(Xs)[:, 1] for c in clfs], axis=1)
    return P, (P >= np.array(thresholds)).astype(int)

def report(pred):
    p, r, f, s = precision_recall_fscore_support(Y["test"], pred, average=None, zero_division=0)
    return {"macro_f1": round(float(f1_score(Y["test"], pred, average="macro", zero_division=0)), 3),
            "micro_f1": round(float(f1_score(Y["test"], pred, average="micro", zero_division=0)), 3),
            "per_label": {LABELS[k]: {"precision": round(float(p[k]), 3), "recall": round(float(r[k]), 3), "f1": round(float(f[k]), 3), "support": int(s[k])} for k in range(len(LABELS))}}

_, pred = predict(X["test"], th)
_, pred05 = predict(X["test"], [0.5] * len(LABELS))
pol = lambda s: df[df.split == s].policy.nunique()
out = {
    "method": "frozen all-MiniLM-L6-v2 mean-pooled, L2-normalised embeddings + per-label logistic regression (class_weight=balanced, C=4)",
    "policies": {s: int(pol(s)) for s in ["train", "val", "test"]},
    "segments": {s: int((df.split == s).sum()) for s in ["train", "val", "test"]},
    "thresholds": dict(zip(LABELS, th)),
    "test_macro_f1": None, "test_micro_f1": None,
    "test_tuned_thresholds": report(pred),
    "test_threshold_0.5": report(pred05),
}
out["test_macro_f1"] = out["test_tuned_thresholds"]["macro_f1"]; out["test_micro_f1"] = out["test_tuned_thresholds"]["micro_f1"]
out["per_label"] = out["test_tuned_thresholds"]["per_label"]

def int8_embeddings(texts):
    """Embeddings from the bundled int8 ONNX MiniLM, exactly as the extension computes them."""
    import onnxruntime as ort
    from transformers import AutoTokenizer
    d = ROOT / "extension" / "models" / "minilm"
    tok, sess = AutoTokenizer.from_pretrained(str(d)), ort.InferenceSession(str(d / "onnx" / "model_quantized.onnx"))
    out = []
    for i in range(0, len(texts), 32):
        e = tok(texts[i:i + 32], truncation=True, max_length=256, padding=True, return_tensors="np")
        h = sess.run(None, {k: e[k].astype(np.int64) for k in ["input_ids", "attention_mask", "token_type_ids"]})[0]
        m = e["attention_mask"][..., None]; v = (h * m).sum(1) / m.sum(1)
        out.append(v / np.linalg.norm(v, axis=1, keepdims=True))
    return np.vstack(out)

if (ROOT / "extension" / "models" / "minilm" / "onnx" / "model_quantized.onnx").exists():
    _, pred8 = predict(int8_embeddings(df[df.split == "test"].text.tolist()), th)
    out["test_int8_onnx_as_shipped"] = report(pred8)

(ROOT / "ml" / "results" / "policy_metrics.json").write_text(json.dumps(out, indent=2))

head = {"embedder": "minilm", "labels": LABELS, "thresholds": th,
        "coef": [np.round(c.coef_[0], 6).tolist() for c in clfs],
        "intercept": [round(float(c.intercept_[0]), 6) for c in clfs]}
(ROOT / "extension" / "models" / "policy-head.json").write_text(json.dumps(head), newline="\n")

ref = df[df.split == "test"].text.tolist()[:20]
P, _ = predict(enc.encode(ref, normalize_embeddings=True), th)
(ROOT / "ml" / "results" / "policy_reference.json").write_text(json.dumps({"texts": ref, "probs": P.round(5).tolist()}))

print(json.dumps({k: out[k] for k in ["policies", "segments"]}))
print("test macro-F1 (tuned thresholds):", out["test_macro_f1"], "| micro-F1:", out["test_micro_f1"])
if "test_int8_onnx_as_shipped" in out:
    print("as shipped (int8 ONNX embeddings): macro-F1", out["test_int8_onnx_as_shipped"]["macro_f1"], "| micro-F1:", out["test_int8_onnx_as_shipped"]["micro_f1"])
for l, m in out["per_label"].items():
    print(f"  {l:40s} P {m['precision']:.2f} R {m['recall']:.2f} F1 {m['f1']:.2f} (n={m['support']})")
