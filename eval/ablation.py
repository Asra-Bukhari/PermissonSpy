"""Ablation and evaluation tables. Reads ONLY saved files (eval/scans/*.json, labels, sites.csv),
so every configuration is compared on identical input.

Outputs eval/results/ablation.json and eval/results/ablation.md.
Usage: python eval/ablation.py
"""
import csv
import json
import random
import re
import statistics
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCANS = ROOT / "eval" / "scans"
OUT = ROOT / "eval" / "results"
CONFIGS = ["C0", "C1", "C2", "C3", "C4"]
LEVELS = ["Low", "Medium", "High"]
EXPECTED = {"A": {"Low"}, "B": {"High"}, "C": {"Medium", "High"}}
PERMS = ["geolocation", "camera", "microphone", "notifications"]
# Pages where the site served a bot check, block or error page instead of its homepage. Decided from
# the captured title/text only (never from the score), and listed in the output so it can be checked.
BLOCK_TITLES = ["just a moment", "access denied", "prove your humanity", "error page"]


def blocked_reason(scan):
    title = (scan.get("title") or "").strip().lower()
    text = (scan.get("text") or "").strip()
    for t in BLOCK_TITLES:
        if title.startswith(t) or (t == "prove your humanity" and t in title): return f"title: {scan.get('title')}"
    if len(text) < 20: return "no visible text captured"
    return None


def load():
    scans = {}
    for f in sorted(SCANS.glob("*.json")):
        r = json.loads(f.read_text(encoding="utf-8"))
        scans[str(r["id"])] = r
    sites = {r["id"]: r for r in csv.DictReader(open(ROOT / "eval" / "sites.csv", encoding="utf-8"))}
    labels = {r["id"]: r["risk_label"].strip().capitalize() for r in csv.DictReader(open(ROOT / "eval" / "labels_abdul.csv", encoding="utf-8"))}
    return scans, sites, labels


def weighted_kappa(a, b, k=3):
    """Linear-weighted Cohen's kappa between two ordinal raters (here: tool vs single human rater)."""
    n = len(a)
    if n == 0: return None
    O = [[0] * k for _ in range(k)]
    for x, y in zip(a, b): O[x][y] += 1
    ra = [sum(O[i]) for i in range(k)]; cb = [sum(O[i][j] for i in range(k)) for j in range(k)]
    w = lambda i, j: abs(i - j) / (k - 1)
    po = sum(w(i, j) * O[i][j] for i in range(k) for j in range(k)) / n
    pe = sum(w(i, j) * ra[i] * cb[j] for i in range(k) for j in range(k)) / (n * n)
    return None if pe == 0 else round(1 - po / pe, 3)


def prf(tool_flag, human_flag):
    tp = sum(t and h for t, h in zip(tool_flag, human_flag))
    fp = sum(t and not h for t, h in zip(tool_flag, human_flag))
    fn = sum((not t) and h for t, h in zip(tool_flag, human_flag))
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    f = 2 * p * r / (p + r) if p + r else 0.0
    return {"tp": tp, "fp": fp, "fn": fn, "precision": round(p, 3), "recall": round(r, 3), "f1": round(f, 3)}


def bootstrap(pairs, stat, n=2000, seed=0):
    if not pairs: return [None, None]
    rnd = random.Random(seed); vals = []
    for _ in range(n):
        s = [pairs[rnd.randrange(len(pairs))] for _ in pairs]
        vals.append(stat(s))
    vals.sort()
    return [round(vals[int(0.025 * n)], 3), round(vals[int(0.975 * n) - 1], 3)]


def pct(values, q):
    v = sorted(values)
    return v[min(len(v) - 1, int(round(q * (len(v) - 1))))] if v else None


def main():
    sys.stdout.reconfigure(encoding="utf-8")   # Windows consoles default to cp1252
    scans, sites, labels = load()
    res = {"n_scan_files": len(scans)}

    # 1. Controlled pages
    ctrl = {}
    for pid in ["A", "B", "C"]:
        r = scans.get(pid)
        if not r or "results" not in r: continue
        ctrl[pid] = {c: {"score": r["results"][c]["score"], "level": r["results"][c]["level"],
                         "correct": r["results"][c]["level"] in EXPECTED[pid],
                         "reasons": [x["id"] for x in r["results"][c]["reasons"]]} for c in CONFIGS}
    res["controlled"] = ctrl
    res["controlled_correct"] = {c: sum(ctrl[p][c]["correct"] for p in ctrl) for c in CONFIGS}

    # 2. Live sites
    live_ok = {k: v for k, v in scans.items() if k.isdigit() and "results" in v}
    clean = lambda e: re.sub(r"\x1b\[[0-9;]*m", "", e).splitlines()[0] if e else e
    live_err = {k: clean(v.get("error")) for k, v in scans.items() if k.isdigit() and "results" not in v}
    res["live"] = {"scanned_ok": len(live_ok), "errors": live_err}
    per_site = []
    for sid, r in sorted(live_ok.items(), key=lambda kv: int(kv[0])):
        row = {"id": sid, "domain": r["domain"], "rater": labels.get(sid), "proposed_category": r["proposedCategory"],
               "text_chars": len((r["scan"].get("title") or "") + (r["scan"].get("description") or "") + (r["scan"].get("text") or "")),
               "third_parties": len(r["scan"]["thirdParties"]), "trackers": sum(t["tracker"] for t in r["scan"]["thirdParties"]),
               "requested": [p for p in PERMS if r["scan"]["evidence"][p]["requested"]],
               "requested_without_click": [p for p in PERMS if r["scan"]["evidence"][p]["withoutGesture"]],
               "granted": [p for p in PERMS if r["scan"]["permissions"].get(p) == "granted"],
               "policy_url_found": bool(r["scan"].get("policyUrl")),
               "blocked": blocked_reason(r["scan"]), "title": (r["scan"].get("title") or "")[:60]}
        for c in CONFIGS:
            x = r["results"][c]; row[c] = {"score": x["score"], "level": x["level"]}
            nec = (x.get("info") or {}).get("necessity")
            if nec: row[c]["category"] = nec["top"]["category"]; row[c]["category_p"] = round(nec["top"]["p"], 3)
            pol = (x.get("info") or {}).get("policy")
            if pol: row[c]["policy_checked"] = pol.get("checked"); row[c]["policy_msg"] = pol.get("message") or "; ".join(pol.get("findings", []))[:200]
        per_site.append(row)
    res["per_site"] = per_site

    # 2a. Share of ordinary sites rated Medium or High per config
    res["medium_or_high"] = {c: sum(s[c]["level"] != "Low" for s in per_site) for c in CONFIGS}
    res["blocked"] = {s["id"]: f'{s["domain"]}: {s["blocked"]}' for s in per_site if s["blocked"]}
    # 2b. Agreement with the single rater (risk level), and flagged precision/recall,
    # on all scanned sites and on the sites whose real homepage was captured.
    res["rater_agreement"], res["rater_n"] = agreement([s for s in per_site if s["rater"] in LEVELS])
    res["rater_agreement_valid"], res["rater_n_valid"] = agreement([s for s in per_site if s["rater"] in LEVELS and not s["blocked"]])
    rated = [s for s in per_site if s["rater"] in LEVELS]
    res["rater_distribution"] = dict(Counter(s["rater"] for s in rated))
    res["rater_distribution_valid"] = dict(Counter(s["rater"] for s in rated if not s["blocked"]))

    # 2c. What happened to the policy check (C3) on each site
    res["policy_outcomes_C3"] = dict(Counter(("checked" if s["C3"].get("policy_checked") else (s["C3"].get("policy_msg") or "?")) for s in per_site))

    # 3. Category vs the proposed category in sites.csv (NOT team gold labels)
    cat = {}
    for c, name in [("C1", "zero-shot"), ("C2", "SetFit")]:
        for subset, rows in [("all", per_site), ("valid", [s for s in per_site if not s["blocked"]])]:
            have = [s for s in rows if "category" in s[c]]
            cat[f"{name} ({subset})"] = {"agree": sum(s[c]["category"] == s["proposed_category"] for s in have), "n": len(have),
                                         "uncertain_low_conf": sum(s[c]["category_p"] < 0.4 for s in have)}
    res["category_vs_proposed"] = cat
    return finish(res, scans, per_site)


def agreement(rated):
    agree = {}
    for c in CONFIGS:
        tool = [LEVELS.index(s[c]["level"]) for s in rated]; hum = [LEVELS.index(s["rater"]) for s in rated]
        pairs = list(zip(tool, hum))
        flags = prf([t > 0 for t in tool], [h > 0 for h in hum])
        agree[c] = {
            "exact": sum(t == h for t, h in pairs), "n": len(pairs),
            "exact_ci95": bootstrap(pairs, lambda s: sum(t == h for t, h in s) / len(s)),
            "weighted_kappa": weighted_kappa(tool, hum),
            "flagged": flags,
            "flagged_f1_ci95": bootstrap(pairs, lambda s: prf([t > 0 for t, _ in s], [h > 0 for _, h in s])["f1"]),
            "confusion_tool_rows_rater_cols": [[sum(1 for t, h in pairs if t == i and h == j) for j in range(3)] for i in range(3)],
        }
    return agree, len(rated)


def finish(res, scans, per_site):
    # 4. Observations
    res["observed"] = {
        "sites_with_any_request": sum(bool(s["requested"]) for s in per_site),
        "requests_without_click": dict(Counter(p for s in per_site for p in s["requested_without_click"])),
        "requests_any": dict(Counter(p for s in per_site for p in s["requested"])),
        "third_parties_median": statistics.median([s["third_parties"] for s in per_site]) if per_site else None,
        "trackers_median": statistics.median([s["trackers"] for s in per_site]) if per_site else None,
        "policy_link_found": sum(s["policy_url_found"] for s in per_site),
        "policy_checked_C3": sum(bool(s["C3"].get("policy_checked")) for s in per_site),
        "max_live_score": {c: max((s[c]["score"] for s in per_site), default=None) for c in CONFIGS},
    }

    # 5. Performance
    allr = [r for r in scans.values() if "results" in r]
    perf = {"collect_ms": [r["perf"]["collectMs"] for r in allr],
            **{f"{c}_ms": [r["results"][c].get("totalMs") for r in allr if r["results"][c].get("totalMs") is not None] for c in CONFIGS},
            "model_load_ms": {k: [r["perf"]["modelLoadMs"].get(k) for r in allr if (r["perf"].get("modelLoadMs") or {}).get(k)] for k in ["minilm", "category"]},
            "js_heap_mb": [r["perf"]["jsHeapMB"] for r in allr if r["perf"].get("jsHeapMB")]}
    summ = lambda v: {"median": pct(v, 0.5), "p90": pct(v, 0.9), "max": max(v) if v else None, "n": len(v)}
    res["performance"] = {k: (summ(v) if isinstance(v, list) else {kk: summ(vv) for kk, vv in v.items()}) for k, v in perf.items()}

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "ablation.json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    (OUT / "ablation.md").write_text(render(res), encoding="utf-8")
    print(render(res))


def render(r):
    L = ["# Ablation results (generated by eval/ablation.py)", ""]
    n = r["live"]["scanned_ok"]
    L += ["## Summary table", "",
          "| Config | Controlled pages correct (of 3) | Live sites rated Medium or High (of %d) | Exact level match with rater (of %d) | Flagged P / R / F1 vs rater | Weighted kappa vs rater |" % (n, r["rater_n"]),
          "|---|---|---|---|---|---|"]
    for c in CONFIGS:
        a = r["rater_agreement"][c]; f = a["flagged"]
        L.append(f"| {c} | {r['controlled_correct'][c]} | {r['medium_or_high'][c]} | {a['exact']}{'' if a['exact_ci95'][0] is None else f" (95% CI {a['exact_ci95'][0]:.2f}–{a['exact_ci95'][1]:.2f} as share)"} | {f['precision']:.2f} / {f['recall']:.2f} / {f['f1']:.2f} | {a['weighted_kappa']} |")
    nv = r["rater_n_valid"]
    L += ["", f"### Same table on the {nv} sites whose real homepage was captured (bot checks and error pages removed)", "",
          "| Config | Exact level match with rater (of %d) | Flagged P / R / F1 vs rater | Weighted kappa vs rater |" % nv, "|---|---|---|---|"]
    for c in CONFIGS:
        a = r["rater_agreement_valid"][c]; f = a["flagged"]
        L.append(f"| {c} | {a['exact']} | {f['precision']:.2f} / {f['recall']:.2f} / {f['f1']:.2f} | {a['weighted_kappa']} |")
    L += ["", f"Rater distribution, all: {r['rater_distribution']}; valid only: {r['rater_distribution_valid']}",
          "", "Weighted kappa is 0 (or undefined) whenever the tool gives every site the same level.",
          "", "## Pages blocked by the site (bot check, access denied or error page)", ""]
    L += [f"- {k}: {v}" for k, v in r["blocked"].items()] or ["- none"]
    L += ["", "## Policy check outcome (C3)", ""] + [f"- {v} × {k}" for k, v in sorted(r["policy_outcomes_C3"].items(), key=lambda kv: -kv[1])]
    L += ["", "## Controlled pages", "", "| Page | " + " | ".join(CONFIGS) + " |", "|---|" + "---|" * len(CONFIGS)]
    for p, row in r["controlled"].items():
        L.append(f"| {p} | " + " | ".join(f"{row[c]['score']} {row[c]['level']} {'✔' if row[c]['correct'] else '✘'}" for c in CONFIGS) + " |")
    L += ["", "## Category (top-1) vs the proposed category in sites.csv (not team gold labels)", ""]
    for k, v in r["category_vs_proposed"].items():
        L.append(f"- {k}: {v['agree']} of {v['n']} agree; {v['uncertain_low_conf']} below 0.4 confidence")
    L += ["", "## Per site", "", "| # | Site | Rater | " + " | ".join(CONFIGS) + " | SetFit category | 3rd parties / trackers | Asked without click | Captured page |",
          "|---|---|---|" + "---|" * len(CONFIGS) + "---|---|---|---|"]
    for s in r["per_site"]:
        L.append(f"| {s['id']} | {s['domain']} | {s['rater']} | " + " | ".join(f"{s[c]['score']} {s[c]['level'][0]}" for c in CONFIGS)
                 + f" | {s['C2'].get('category', '-')} ({s['C2'].get('category_p', '-')}) | {s['third_parties']} / {s['trackers']} | {', '.join(s['requested_without_click']) or '-'} | {'BLOCKED: ' + s['blocked'] if s['blocked'] else 'homepage'} |")
    if r["live"]["errors"]:
        L += ["", "## Scan errors", ""] + [f"- {k}: {v}" for k, v in r["live"]["errors"].items()]
    L += ["", "## Observed behaviour", "", "```", json.dumps(r["observed"], indent=1), "```",
          "", "## Performance (ms unless noted)", "", "```", json.dumps(r["performance"], indent=1), "```"]
    return "\n".join(L) + "\n"


if __name__ == "__main__":
    main()
