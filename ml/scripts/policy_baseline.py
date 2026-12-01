"""Reference point for the policy model: frozen MiniLM embeddings + one logistic regression per
label (no fine-tuning). Same split, same per-label threshold tuning on validation policies.
Used only for comparison in the report; it is not shipped in the extension.

Output: ml/results/policy_baseline_metrics.json
Usage:  python ml/scripts/policy_baseline.py
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sentence_transformers import SentenceTransformer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, precision_recall_fscore_support

ROOT = Path(__file__).resolve().parents[2]
LABELS = ["First Party Collection/Use", "Third Party Sharing/Collection", "User Choice/Control",
          "User Access, Edit and Deletion", "Data Retention", "Data Security", "Policy Change",
          "Do Not Track", "International and Specific Audiences", "Other"]

df = pd.read_csv(ROOT / "ml" / "data" / "opp115_segments.csv")
enc = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")
X = {s: enc.encode(df[df.split == s].text.tolist(), normalize_embeddings=True, batch_size=64, show_progress_bar=False) for s in ["train", "val", "test"]}
Y = {s: df[df.split == s][LABELS].values for s in ["train", "val", "test"]}

grid = np.round(np.arange(0.05, 0.96, 0.05), 2)
pv, pt, th = [], [], []
for k in range(len(LABELS)):
    clf = LogisticRegression(max_iter=3000, class_weight="balanced", C=4.0).fit(X["train"], Y["train"][:, k])
    v, t = clf.predict_proba(X["val"])[:, 1], clf.predict_proba(X["test"])[:, 1]
    best = grid[int(np.argmax([f1_score(Y["val"][:, k], v >= g, zero_division=0) for g in grid]))]
    pv.append(v); pt.append(t); th.append(float(best))
pred = np.stack([np.array(pt[k]) >= th[k] for k in range(len(LABELS))], axis=1).astype(int)
p, r, f, s = precision_recall_fscore_support(Y["test"], pred, average=None, zero_division=0)
out = {
    "method": "frozen all-MiniLM-L6-v2 mean-pooled embeddings + per-label logistic regression (class_weight=balanced)",
    "test_macro_f1": round(float(f1_score(Y["test"], pred, average="macro", zero_division=0)), 3),
    "test_micro_f1": round(float(f1_score(Y["test"], pred, average="micro", zero_division=0)), 3),
    "per_label": {LABELS[k]: {"precision": round(float(p[k]), 3), "recall": round(float(r[k]), 3), "f1": round(float(f[k]), 3), "support": int(s[k])} for k in range(len(LABELS))},
}
(ROOT / "ml" / "results" / "policy_baseline_metrics.json").write_text(json.dumps(out, indent=2))
print("baseline test macro-F1", out["test_macro_f1"], "micro-F1", out["test_micro_f1"])
for l, m in out["per_label"].items():
    print(f"  {l:40s} P {m['precision']:.2f} R {m['recall']:.2f} F1 {m['f1']:.2f} (n={m['support']})")
