#!/usr/bin/env python3
"""
The point of the arena: the episode log is a tabular ML dataset.

Given only the FIRST 20 TICKS of an episode, predict:
  1. `winner`          -- will this run take the top net worth on its seed?  (classification)
  2. `final_net_worth` -- what will it be worth after all 120 ticks?          (regression)

The policy name is deliberately NOT a feature. If it were, both tasks collapse to
"look up which policy this is" -- the model has to read the economy's dynamics
instead.

Primary engine is Yann's TabICL FaaS (a tabular foundation model, in-context:
"fitting" is just shipping the training table along with the query). If the FaaS
is unreachable, it falls back to a scikit-learn baseline and says so loudly.

    python3 arena/predict.py                    # needs only the stdlib + curl
    python3 arena/predict.py --sklearn          # force the local baseline
    python3 arena/predict.py --window 20 --test-seeds 15

The sklearn fallback needs scikit-learn:  uv venv .venv-arena &&
uv pip install --python .venv-arena/bin/python scikit-learn
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import subprocess
import sys
import tempfile
from collections import defaultdict

FAAS = "https://api.tabicl.org"
DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")

# Columns read at the end of the observation window (a level).
LEVEL_COLS = [
    "gold",
    "net_worth",
    "seeds_total",
    "seed_value",
    "tilled_tiles",
    "planted_tiles",
    "mature_crops",
    "plot_utilization",
    "harvested_total",
]
# Columns averaged over the window (a rate).
RATE_COLS = [
    "n_actions",
    "n_till",
    "n_plant",
    "n_water",
    "n_harvest",
    "n_buy",
    "n_invalid",
    "harvest_revenue_tick",
    "seed_spend_tick",
    "mean_agent_energy",
]


# --------------------------------------------------------------------------- #
# Feature building
# --------------------------------------------------------------------------- #
def build_features(ticks_path: str, episodes_path: str, window: int):
    by_ep: dict[str, list[dict]] = defaultdict(list)
    with open(ticks_path, newline="") as f:
        for row in csv.DictReader(f):
            if int(row["tick"]) <= window:
                by_ep[row["episode_id"]].append(row)

    meta: dict[str, dict] = {}
    with open(episodes_path, newline="") as f:
        for row in csv.DictReader(f):
            meta[row["episode_id"]] = row

    feat_names = (
        [f"{c}_at_t{window}" for c in LEVEL_COLS]
        + [f"{c}_mean" for c in RATE_COLS]
        + ["net_worth_slope", "gold_slope", "frac_rain", "frac_drought", "frac_storm"]
    )
    rows = []
    for ep, ticks in sorted(by_ep.items()):
        ticks.sort(key=lambda r: int(r["tick"]))
        last, half = ticks[-1], ticks[len(ticks) // 2]
        vec = [float(last[c]) for c in LEVEL_COLS]
        vec += [sum(float(t[c]) for t in ticks) / len(ticks) for c in RATE_COLS]
        vec += [
            float(last["net_worth"]) - float(half["net_worth"]),
            float(last["gold"]) - float(half["gold"]),
            sum(t["weather"] == "rain" for t in ticks) / len(ticks),
            sum(t["weather"] == "drought" for t in ticks) / len(ticks),
            sum(t["weather"] == "storm" for t in ticks) / len(ticks),
        ]
        m = meta[ep]
        rows.append(
            {
                "episode_id": ep,
                "seed": int(m["seed"]),
                "policy": m["policy"],  # kept for reporting only, never a feature
                "x": vec,
                "winner": int(m["winner"]),
                "final_net_worth": float(m["final_net_worth"]),
            }
        )
    return feat_names, rows


def split_by_seed(rows, n_test_seeds: int):
    """Leave-seeds-out. All episodes of a seed move together, so the weather
    sequence a test episode faced is never in the training context."""
    seeds = sorted({r["seed"] for r in rows})
    test_seeds = set(seeds[-n_test_seeds:])
    train = [r for r in rows if r["seed"] not in test_seeds]
    test = [r for r in rows if r["seed"] in test_seeds]
    return train, test, sorted(test_seeds)


# --------------------------------------------------------------------------- #
# TabICL FaaS
# --------------------------------------------------------------------------- #
def write_csv(path, header, rows):
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def faas_infer(task, feat_names, train, test, target_key, output_type=None):
    """POST /v1/infer -- stateless fit+predict. curl keeps us stdlib-only and
    sidesteps the 403 that urllib's default User-Agent earns from the edge."""
    with tempfile.TemporaryDirectory() as td:
        tr = os.path.join(td, "train.csv")
        te = os.path.join(td, "test.csv")
        write_csv(tr, feat_names + ["__target__"], [r["x"] + [r[target_key]] for r in train])
        write_csv(te, feat_names, [r["x"] for r in test])
        data = {"task": task, "schema": {"target": "__target__"}}
        if output_type:
            data["output_type"] = output_type
        out = subprocess.run(
            [
                "curl", "-sS", "--max-time", "300", f"{FAAS}/v1/infer",
                "-F", f"data={json.dumps(data)}",
                "-F", f"train_file=@{tr};type=text/csv",
                "-F", f"test_file=@{te};type=text/csv",
            ],
            capture_output=True,
            text=True,
        )
    if out.returncode != 0:
        raise RuntimeError(f"curl failed: {out.stderr.strip()}")
    try:
        payload = json.loads(out.stdout)
    except json.JSONDecodeError:
        raise RuntimeError(f"non-JSON response: {out.stdout[:300]}")
    if "prediction" not in payload:
        raise RuntimeError(f"FaaS error: {out.stdout[:300]}")
    return payload


def faas_health() -> bool:
    out = subprocess.run(
        ["curl", "-sS", "--max-time", "60", f"{FAAS}/health"], capture_output=True, text=True
    )
    return out.returncode == 0 and '"ok"' in out.stdout


# --------------------------------------------------------------------------- #
# sklearn fallback
# --------------------------------------------------------------------------- #
def sklearn_predict(feat_names, train, test):
    from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor

    xtr = [r["x"] for r in train]
    clf = HistGradientBoostingClassifier(random_state=0).fit(xtr, [r["winner"] for r in train])
    reg = HistGradientBoostingRegressor(random_state=0).fit(
        xtr, [r["final_net_worth"] for r in train]
    )
    xte = [r["x"] for r in test]
    return list(clf.predict(xte)), list(reg.predict(xte))


# --------------------------------------------------------------------------- #
# Metrics
# --------------------------------------------------------------------------- #
def report_classification(test, pred):
    truth = [r["winner"] for r in test]
    acc = sum(p == t for p, t in zip(pred, truth)) / len(truth)
    majority = max(truth.count(0), truth.count(1)) / len(truth)
    tp = sum(p == 1 and t == 1 for p, t in zip(pred, truth))
    fp = sum(p == 1 and t == 0 for p, t in zip(pred, truth))
    fn = sum(p == 0 and t == 1 for p, t in zip(pred, truth))
    prec = tp / (tp + fp) if tp + fp else 0.0
    rec = tp / (tp + fn) if tp + fn else 0.0
    print(f"  accuracy            {acc:.3f}   (majority-class baseline {majority:.3f})")
    print(f"  winner precision    {prec:.3f}")
    print(f"  winner recall       {rec:.3f}")
    seeds = sorted({r["seed"] for r in test})
    hits = 0
    for s in seeds:
        idx = [i for i, r in enumerate(test) if r["seed"] == s]
        flagged = [i for i in idx if pred[i] == 1]
        if len(flagged) == 1 and test[flagged[0]]["winner"] == 1:
            hits += 1
    print(f"  seeds where exactly one episode was flagged and it was the true winner: "
          f"{hits}/{len(seeds)}")


def report_regression(test, pred):
    truth = [r["final_net_worth"] for r in test]
    mae = sum(abs(p - t) for p, t in zip(pred, truth)) / len(truth)
    mean = sum(truth) / len(truth)
    mae_base = sum(abs(mean - t) for t in truth) / len(truth)
    ss_res = sum((p - t) ** 2 for p, t in zip(pred, truth))
    ss_tot = sum((t - mean) ** 2 for t in truth)
    r2 = 1 - ss_res / ss_tot if ss_tot else float("nan")
    print(f"  MAE                 {mae:8.1f}  (predict-the-mean baseline {mae_base:.1f})")
    print(f"  R^2                 {r2:8.3f}")
    print(f"  RMSE                {math.sqrt(ss_res / len(truth)):8.1f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=DATA)
    ap.add_argument("--window", type=int, default=20, help="ticks of history the model sees")
    ap.add_argument("--test-seeds", type=int, default=15)
    ap.add_argument("--sklearn", action="store_true", help="skip the FaaS entirely")
    args = ap.parse_args()

    feat_names, rows = build_features(
        os.path.join(args.data, "ticks.csv"),
        os.path.join(args.data, "episodes.csv"),
        args.window,
    )
    train, test, test_seeds = split_by_seed(rows, args.test_seeds)
    print(f"dataset: {len(rows)} episodes, {len(feat_names)} features from the first "
          f"{args.window} ticks")
    print(f"split:   {len(train)} train / {len(test)} test  "
          f"(leave-seeds-out; held-out seeds {test_seeds[0]}..{test_seeds[-1]})")
    print(f"target:  winner rate in test = "
          f"{sum(r['winner'] for r in test)}/{len(test)}")

    engine = "sklearn (HistGradientBoosting)"
    if not args.sklearn:
        print(f"\nwarming {FAAS} ...", end=" ", flush=True)
        if faas_health():
            print("ok")
            try:
                clf_out = faas_infer("classification", feat_names, train, test, "winner",
                                     output_type="probas")
                classes = [int(c) for c in clf_out["classes"]]
                pos = classes.index(1)
                cls_pred = [1 if p[pos] >= 0.5 else 0 for p in clf_out["prediction"]]
                reg_out = faas_infer("regression", feat_names, train, test, "final_net_worth")
                reg_pred = [float(v) for v in reg_out["prediction"]]
                engine = (
                    f"TabICL FaaS ({FAAS}) -- "
                    f"{clf_out.get('duration_seconds', '?')}s clf, "
                    f"{reg_out.get('duration_seconds', '?')}s reg"
                )
                print(f"\nengine: {engine}")
                print("\n[1] winner classification (from first %d ticks)" % args.window)
                report_classification(test, cls_pred)
                print("\n[2] final_net_worth regression (from first %d ticks)" % args.window)
                report_regression(test, reg_pred)
                return
            except Exception as e:  # noqa: BLE001
                print(f"\n!! TabICL FaaS failed: {e}")
                print("!! FALLING BACK to a local scikit-learn baseline. "
                      "These numbers are NOT from a tabular foundation model.")
        else:
            print("unreachable")
            print("!! TabICL FaaS unreachable. FALLING BACK to a local scikit-learn baseline. "
                  "These numbers are NOT from a tabular foundation model.")

    try:
        cls_pred, reg_pred = sklearn_predict(feat_names, train, test)
    except ImportError:
        sys.exit("scikit-learn is not installed and the FaaS was unavailable — no engine to run.")
    print(f"\nengine: {engine}")
    print("\n[1] winner classification (from first %d ticks)" % args.window)
    report_classification(test, cls_pred)
    print("\n[2] final_net_worth regression (from first %d ticks)" % args.window)
    report_regression(test, reg_pred)


if __name__ == "__main__":
    main()
