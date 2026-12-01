"""EXPERIMENT (not shipped): fine-tune MiniLM end to end on OPP-115 to label policy segments.

The proposal planned a fine-tuned MiniLM. On CPU, two runs (lr 5e-5 x 4 epochs, lr 2e-4 x 5 epochs,
about 1.5 h each) both scored below the frozen-embedding approach in train_policy_head.py, which
is what the extension ships. This script is kept so the comparison can be reproduced.

Input:  ml/data/opp115_segments.csv  (from prepare_opp115.py; split already assigned BY POLICY)
Output: ml/models/policy/                         fine-tuned model + tokenizer (not bundled)
        ml/results/policy_finetune_metrics.json   per-label precision/recall/F1 on the test policies

Usage: python ml/scripts/train_policy.py [--lr 2e-4] [--epochs 5] [--batch 32]
"""
import argparse
import json
import random
from pathlib import Path

import numpy as np
import pandas as pd
import torch
from datasets import Dataset
from sklearn.metrics import f1_score, precision_recall_fscore_support
from transformers import (AutoModelForSequenceClassification, AutoTokenizer, DataCollatorWithPadding,
                          Trainer, TrainingArguments)

ROOT = Path(__file__).resolve().parents[2]
MODEL = "sentence-transformers/all-MiniLM-L6-v2"
LABELS = ["First Party Collection/Use", "Third Party Sharing/Collection", "User Choice/Control",
          "User Access, Edit and Deletion", "Data Retention", "Data Security", "Policy Change",
          "Do Not Track", "International and Specific Audiences", "Other"]
SEED = 42


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=float, default=4)
    ap.add_argument("--lr", type=float, default=5e-5)
    ap.add_argument("--batch", type=int, default=32)
    args = ap.parse_args()
    random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED)
    torch.set_num_threads(max(1, torch.get_num_threads()))

    df = pd.read_csv(ROOT / "ml" / "data" / "opp115_segments.csv")
    df["labels"] = df[LABELS].astype(float).values.tolist()
    parts = {s: df[df["split"] == s].reset_index(drop=True) for s in ["train", "val", "test"]}
    for s, d in parts.items():
        print(f"{s}: {d['policy_id'].nunique()} policies, {len(d)} segments")
    assert not set(parts["train"]["policy_id"]) & set(parts["test"]["policy_id"]), "policy leakage"

    tok = AutoTokenizer.from_pretrained(MODEL)

    def encode(batch):
        enc = tok(batch["text"], truncation=True, max_length=256)
        enc["labels"] = batch["labels"]
        return enc

    ds = {s: Dataset.from_pandas(d[["text", "labels"]], preserve_index=False).map(encode, batched=True, remove_columns=["text"])
          for s, d in parts.items()}

    model = AutoModelForSequenceClassification.from_pretrained(
        MODEL, num_labels=len(LABELS), problem_type="multi_label_classification",
        id2label=dict(enumerate(LABELS)), label2id={l: i for i, l in enumerate(LABELS)})

    def metrics(p):
        probs = 1 / (1 + np.exp(-p.predictions))
        return {"macro_f1": f1_score(p.label_ids, (probs >= 0.5).astype(int), average="macro", zero_division=0)}

    out_dir = ROOT / "ml" / "models" / "policy"
    warmup = int(0.1 * args.epochs * -(-len(ds["train"]) // args.batch))  # 10% of optimisation steps
    targs = TrainingArguments(
        output_dir=str(ROOT / "ml" / "models" / "policy-checkpoints"), learning_rate=args.lr,
        num_train_epochs=args.epochs, per_device_train_batch_size=args.batch, per_device_eval_batch_size=64,
        eval_strategy="epoch", save_strategy="no", report_to="none", seed=SEED, logging_steps=20,
        warmup_steps=warmup, weight_decay=0.01)
    trainer = Trainer(model=model, args=targs, train_dataset=ds["train"], eval_dataset=ds["val"],
                      processing_class=tok, data_collator=DataCollatorWithPadding(tok), compute_metrics=metrics)
    trainer.train()
    trainer.save_model(str(out_dir)); tok.save_pretrained(str(out_dir))

    def probs_for(split):
        p = trainer.predict(ds[split])
        return 1 / (1 + np.exp(-p.predictions)), np.array(parts[split]["labels"].tolist())

    # One threshold per label, chosen on VALIDATION policies to maximise F1.
    vp, vy = probs_for("val")
    grid = np.round(np.arange(0.05, 0.96, 0.05), 2)
    thresholds = []
    for k in range(len(LABELS)):
        f1s = [f1_score(vy[:, k], vp[:, k] >= t, zero_division=0) for t in grid]
        thresholds.append(float(grid[int(np.argmax(f1s))]) if vy[:, k].sum() > 0 else 0.5)

    tp, ty = probs_for("test")
    def report(th):
        pred = np.stack([tp[:, k] >= th[k] for k in range(len(LABELS))], axis=1).astype(int)
        p, r, f, s = precision_recall_fscore_support(ty, pred, average=None, zero_division=0)
        per = {LABELS[k]: {"precision": round(float(p[k]), 3), "recall": round(float(r[k]), 3),
                           "f1": round(float(f[k]), 3), "support": int(s[k])} for k in range(len(LABELS))}
        return {"per_label": per,
                "macro_f1": round(float(f1_score(ty, pred, average="macro", zero_division=0)), 3),
                "micro_f1": round(float(f1_score(ty, pred, average="micro", zero_division=0)), 3)}

    results = {
        "model": MODEL, "epochs": args.epochs, "lr": args.lr,
        "policies": {s: int(d["policy_id"].nunique()) for s, d in parts.items()},
        "segments": {s: len(d) for s, d in parts.items()},
        "thresholds": dict(zip(LABELS, thresholds)),
        "test_tuned_thresholds": report(thresholds),
        "test_threshold_0.5": report([0.5] * len(LABELS)),
    }
    (ROOT / "ml" / "results").mkdir(parents=True, exist_ok=True)
    (ROOT / "ml" / "results" / "policy_finetune_metrics.json").write_text(json.dumps(results, indent=2))
    print(json.dumps({k: results[k] for k in ["policies", "segments"]}))
    print("test macro-F1 (tuned thresholds):", results["test_tuned_thresholds"]["macro_f1"],
          "| micro-F1:", results["test_tuned_thresholds"]["micro_f1"])
    for l, m in results["test_tuned_thresholds"]["per_label"].items():
        print(f"  {l:40s} P {m['precision']:.2f} R {m['recall']:.2f} F1 {m['f1']:.2f} (n={m['support']})")


if __name__ == "__main__":
    main()
