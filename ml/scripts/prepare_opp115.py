"""Build the segment-level OPP-115 table used to fine-tune the policy model.

Download OPP-115_v1_0.zip from https://usableprivacy.org/data (research, teaching and
scholarship use only; cite Wilson et al., ACL 2016) into ml/data/raw/. It is not
redistributed in this repository.

Labels (default, --labels votes): majority vote over the three annotators. A segment gets a
data-practice category if at least --min-votes (default 2) of the 3 annotators gave that
category to that segment (counted from annotations/). This is the usual segment-level labelling
in work on OPP-115.

Alternative (--labels consolidated): the consolidated files at --threshold. We do not use them
by default: consolidation merges practices only when their details closely overlap, so two
annotators who agree on the category but differ in attributes stay as separate "singlets".
Counting only merged practices then drops most agreed labels (e.g. 304 vs 945 Third Party
Sharing segments), and counting singlets as well includes one-annotator labels. Policies are split 80/10/10 into train/val/test BY POLICY (segments
from one policy resemble each other, so a segment-level split would leak). Policies whose site
is in eval/sites.csv are forced into the test split, so they are never used for training.

Output: ml/data/opp115_segments.csv  (policy_id, policy, segment_id, text, split, 10 label columns)
Usage:  python ml/scripts/prepare_opp115.py [--labels votes --min-votes 2]
"""
import argparse
import csv
import html
import io
import random
import re
import zipfile
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ZIP = ROOT / "ml" / "data" / "raw" / "OPP-115_v1_0.zip"
OUT = ROOT / "ml" / "data" / "opp115_segments.csv"
LABELS = ["First Party Collection/Use", "Third Party Sharing/Collection", "User Choice/Control",
          "User Access, Edit and Deletion", "Data Retention", "Data Security", "Policy Change",
          "Do Not Track", "International and Specific Audiences", "Other"]
SEED = 42


def strip_html(s):
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--threshold", default="0.75", choices=["0.5", "0.75", "1.0"])
    ap.add_argument("--labels", default="votes", choices=["votes", "consolidated"])
    ap.add_argument("--min-votes", type=int, default=2)
    args = ap.parse_args()
    if not ZIP.exists():
        raise SystemExit(f"Missing {ZIP}. Download OPP-115_v1_0.zip from https://usableprivacy.org/data first.")
    z = zipfile.ZipFile(ZIP)
    names = z.namelist()
    sanitized = {Path(n).stem: n for n in names if "/sanitized_policies/" in n and n.endswith(".html")}
    src_dir = "/annotations/" if args.labels == "votes" else f"/consolidation/threshold-{args.threshold}-overlap-similarity/"
    consolidated = {Path(n).stem: n for n in names if src_dir in n and n.endswith(".csv")}
    if not consolidated:
        raise SystemExit(f"No annotation files found under *{src_dir}; check the zip layout.")
    print(f"{len(sanitized)} sanitized policies, {len(consolidated)} annotation files ({src_dir}, labels={args.labels})")

    test_sites = {r["domain"].lower() for r in csv.DictReader(open(ROOT / "eval" / "sites.csv", encoding="utf-8"))}

    rows = []
    unknown = defaultdict(int)
    for stem, cpath in sorted(consolidated.items()):
        if stem not in sanitized: continue
        policy_id, _, policy = stem.partition("_")
        segments = z.read(sanitized[stem]).decode("utf-8", "ignore").split("|||")
        votes = defaultdict(set)                     # (segment, category) -> annotator ids
        for rec in csv.reader(io.TextIOWrapper(z.open(cpath), encoding="utf-8")):
            # annotation_id, batch_id, annotator_id, policy_id, segment_id, category, attributes, date, url
            if len(rec) < 6: continue
            seg, cat = int(rec[4]), rec[5].strip()
            if cat not in LABELS: unknown[cat] += 1; continue
            votes[(seg, cat)].add(rec[2] if args.labels == "votes" else "consolidated")
        need = args.min_votes if args.labels == "votes" else 1
        labels = defaultdict(set)
        for (seg, cat), who in votes.items():
            if len(who) >= need: labels[seg].add(cat)
        for i, raw in enumerate(segments):
            text = strip_html(raw)
            if len(text) < 20: continue
            rows.append({"policy_id": int(policy_id), "policy": policy, "segment_id": i, "text": text,
                         **{l: int(l in labels[i]) for l in LABELS}})
    if unknown: print("ignored unknown categories:", dict(unknown))

    # Split by policy; test-set sites go to the OPP-115 test split.
    policies = sorted({(r["policy_id"], r["policy"]) for r in rows})
    forced = [p for p in policies if any(p[1].lower() == d or p[1].lower().endswith("." + d) for d in test_sites)]
    rest = [p for p in policies if p not in forced]
    random.Random(SEED).shuffle(rest)
    n = len(policies)
    n_test = max(round(0.1 * n) - len(forced), 0); n_val = round(0.1 * n)
    split = {p[0]: "test" for p in forced}
    split.update({p[0]: "test" for p in rest[:n_test]})
    split.update({p[0]: "val" for p in rest[n_test:n_test + n_val]})
    split.update({p[0]: "train" for p in rest[n_test + n_val:]})
    for r in rows: r["split"] = split[r["policy_id"]]

    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["policy_id", "policy", "segment_id", "text", "split"] + LABELS)
        w.writeheader(); w.writerows(rows)
    print(f"{len(rows)} segments from {n} policies -> {OUT}")
    print("forced into test (test-set sites):", [p[1] for p in forced])
    for s in ["train", "val", "test"]:
        rs = [r for r in rows if r["split"] == s]
        print(f"  {s}: {len({r['policy_id'] for r in rs})} policies, {len(rs)} segments")
    print("label counts:", {l: sum(r[l] for r in rows) for l in LABELS})
    print("segments with no label:", sum(1 for r in rows if not any(r[l] for l in LABELS)))


if __name__ == "__main__":
    main()
