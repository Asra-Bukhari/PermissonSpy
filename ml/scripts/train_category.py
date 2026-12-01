"""Page-category models for the necessity score (ML layer 1).

Three variants, all on top of sentence-transformers/all-MiniLM-L6-v2:
  A. zero-shot   cosine similarity to one-line category descriptions, temperature softmax
  B. centroids   nearest class mean of the training-example embeddings (offline comparison only)
  C. SetFit      contrastive fine-tuning of the encoder on example pairs + logistic-regression head

Training data: ml/data/categories_train.csv (16 per category). Dev data: categories_dev.csv
(4 per category). Neither contains text from the test sites in eval/sites.csv.

Outputs
  ml/models/category-setfit/            fine-tuned encoder (sentence-transformers format)
  extension/models/category-head.json   logistic-regression head (classes, coef, intercept)
  extension/models/zeroshot.json        temperature for the zero-shot softmax
  ml/results/category_metrics.json      dev-set accuracy, macro-F1, confusion matrices

Usage: python ml/scripts/train_category.py [--no-setfit-lib]
"""
import argparse
import json
import random
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.special import softmax
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "ml" / "data"
MODELS = ROOT / "ml" / "models"
EXT_MODELS = ROOT / "extension" / "models"
RESULTS = ROOT / "ml" / "results"
BASE = "sentence-transformers/all-MiniLM-L6-v2"
SEED = 42


def set_seed(seed=SEED):
    import torch
    random.seed(seed); np.random.seed(seed); torch.manual_seed(seed)


def metrics(y_true, y_pred, n):
    return {
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "macro_f1": round(float(f1_score(y_true, y_pred, average="macro", labels=list(range(n)), zero_division=0)), 4),
        "correct": int((np.array(y_true) == np.array(y_pred)).sum()),
        "total": len(y_true),
        "confusion": confusion_matrix(y_true, y_pred, labels=list(range(n))).tolist(),
    }


def train_setfit_lib(train_df, cats):
    """SetFit via the official library."""
    from datasets import Dataset
    from setfit import SetFitModel, Trainer, TrainingArguments

    model = SetFitModel.from_pretrained(BASE)
    args = TrainingArguments(batch_size=16, num_epochs=1, num_iterations=20, seed=SEED)
    ds = Dataset.from_pandas(train_df[["text", "y"]].rename(columns={"y": "label"}), preserve_index=False)
    trainer = Trainer(model=model, args=args, train_dataset=ds)
    trainer.train()
    return model.model_body, model.model_head, "setfit library"


def train_setfit_manual(train_df, cats):
    """The same method written out with sentence-transformers (fallback if the setfit
    package is incompatible): R=20 positive and 20 negative pairs per example, cosine
    similarity loss, 1 epoch, then a logistic-regression head on the tuned embeddings."""
    from sentence_transformers import InputExample, SentenceTransformer, losses
    from torch.utils.data import DataLoader

    rng = random.Random(SEED)
    texts, ys = train_df["text"].tolist(), train_df["y"].tolist()
    by_class = {}
    for t, y in zip(texts, ys):
        by_class.setdefault(y, []).append(t)
    pairs = []
    for _ in range(20):
        for t, y in zip(texts, ys):
            pos = rng.choice([x for x in by_class[y] if x != t])
            neg = rng.choice([x for c, xs in by_class.items() if c != y for x in xs])
            pairs.append(InputExample(texts=[t, pos], label=1.0))
            pairs.append(InputExample(texts=[t, neg], label=0.0))
    body = SentenceTransformer(BASE)
    loader = DataLoader(pairs, shuffle=True, batch_size=16)
    body.fit(train_objectives=[(loader, losses.CosineSimilarityLoss(body))], epochs=1,
             warmup_steps=int(0.1 * len(loader)), show_progress_bar=True)
    head = LogisticRegression(max_iter=2000)
    head.fit(body.encode(texts, normalize_embeddings=True), ys)
    return body, head, "manual SetFit (sentence-transformers)"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-setfit-lib", action="store_true", help="use the manual SetFit implementation")
    args = ap.parse_args()
    set_seed()
    from sentence_transformers import SentenceTransformer

    meta = json.loads((ROOT / "extension" / "data" / "categories.json").read_text(encoding="utf-8"))
    cats = meta["categories"]
    cid = {c: i for i, c in enumerate(cats)}
    train = pd.read_csv(DATA / "categories_train.csv"); train["y"] = train["label"].map(cid)
    dev = pd.read_csv(DATA / "categories_dev.csv"); dev["y"] = dev["label"].map(cid)
    assert train["y"].notna().all() and dev["y"].notna().all(), "unknown label in CSV"
    n = len(cats)
    out = {"categories": cats, "train_size": len(train), "dev_size": len(dev)}

    # A. zero-shot
    base = SentenceTransformer(BASE)
    label_emb = base.encode([meta["zeroShotDescriptions"][c] for c in cats], normalize_embeddings=True)
    dev_emb = base.encode(dev["text"].tolist(), normalize_embeddings=True)
    train_emb = base.encode(train["text"].tolist(), normalize_embeddings=True)
    sims = dev_emb @ label_emb.T
    pred = sims.argmax(1)
    # Temperature only changes confidence, not the argmax. Choose T by dev log-loss.
    best_T, best_ll = None, 1e9
    for T in [0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2]:
        p = softmax(sims / T, axis=1)
        ll = -np.mean(np.log(p[np.arange(len(dev)), dev["y"]] + 1e-12))
        if ll < best_ll: best_T, best_ll = T, ll
    out["zeroshot"] = {**metrics(dev["y"], pred, n), "temperature": best_T, "dev_log_loss": round(float(best_ll), 4)}

    # B. few-shot centroids (offline middle row)
    cents = np.stack([train_emb[train["y"] == k].mean(0) for k in range(n)])
    cents /= np.linalg.norm(cents, axis=1, keepdims=True)
    out["centroids"] = metrics(dev["y"], (dev_emb @ cents.T).argmax(1), n)

    # C. SetFit
    method = None
    if not args.no_setfit_lib:
        try:
            body, head, method = train_setfit_lib(train, cats)
        except Exception as e:  # incompatible versions etc.
            print("setfit library failed, falling back to manual SetFit:", repr(e)[:300])
    if method is None:
        body, head, method = train_setfit_manual(train, cats)
    emb = body.encode(dev["text"].tolist(), normalize_embeddings=True)
    probs = head.predict_proba(emb)
    classes = [int(c) for c in head.classes_]
    pred = np.array(classes)[probs.argmax(1)]
    out["setfit"] = {**metrics(dev["y"], pred, n), "method": method}

    MODELS.mkdir(parents=True, exist_ok=True); EXT_MODELS.mkdir(parents=True, exist_ok=True); RESULTS.mkdir(parents=True, exist_ok=True)
    body.save(str(MODELS / "category-setfit"))
    (EXT_MODELS / "category-head.json").write_text(json.dumps({
        "classes": classes, "coef": head.coef_.tolist(), "intercept": head.intercept_.tolist(),
        "normalize": True, "pooling": "mean", "method": method,
    }))
    (EXT_MODELS / "zeroshot.json").write_text(json.dumps({"temperature": best_T, "model": "minilm"}))
    # Reference probabilities for the JS parity check.
    ref_texts = dev["text"].tolist()[:20]
    (RESULTS / "category_reference.json").write_text(json.dumps({
        "texts": ref_texts,
        "setfit_probs": head.predict_proba(body.encode(ref_texts, normalize_embeddings=True)).round(5).tolist(),
        "zeroshot_probs": softmax((base.encode(ref_texts, normalize_embeddings=True) @ label_emb.T) / best_T, axis=1).round(5).tolist(),
    }))
    (RESULTS / "category_metrics.json").write_text(json.dumps(out, indent=2))
    for k in ["zeroshot", "centroids", "setfit"]:
        print(f"{k:10s} dev accuracy {out[k]['accuracy']:.3f} ({out[k]['correct']}/{out[k]['total']})  macro-F1 {out[k]['macro_f1']:.3f}")
    print("SetFit method:", method, "| zero-shot T =", best_T)


if __name__ == "__main__":
    main()
