"""Results table + tradeoff plot for the Milestone 2 report.

Reads the results/*.json files the website writes and recomputes every
statistic from the raw per-inference data (so old files without newer summary
fields still work). Writes into figures/:
  results_table.png / .pdf   the Section IV table
  results_table.csv          same numbers, for a Word/LaTeX table
  tradeoff.png / .pdf        accuracy vs. the binding constraints

Run from the website repo root:
  python scripts/report_figures.py
"""

import csv
import json
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.ticker import FixedLocator, FuncFormatter, NullFormatter

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "results"
OUT = ROOT / "figures"

# Targets (Section I).
LATENCY_TARGET_MS = 200.0     # P99 end-to-end (5 FPS)
MNAE_FLOOR = 15.77            # P50 MNAE must stay below this (%)
RAM_TARGET_KB = 256.0         # peak inference memory
SIZE_TARGET_KB = 1024.0       # INT8 model in flash, 1 MB

# Pipeline order. Params / MMACs describe the model (Section II); they are
# not measured on the board. Size = bytes of the INT8 .tflite flashed to the
# ESP (LowPowerCvML/models/tflite/benchmark_model*_int8.tflite).
CONFIGS = [
    # (results file prefix, label, input res, params, MMACs, INT8 file bytes)
    ("baseline_int8",        "Baseline",            224, 2_616_522, 330.87, 3_174_864),
    ("160x160_int8_ft",      "Res. 160",            160, 2_616_522, 168.83, 3_174_864),
    ("128x128_int8_ft",      "Res. 128",            128, 2_616_522, 108.07, 3_174_864),
    ("96x96_int8_ft",        "Res. 96",              96, 2_616_522,  60.81, 3_174_864),
    ("96x96_int8_fs_p75_fs", "Res. 96 + prune 75%",  96, 1_920_770,  49.94, 2_369_816),
    ("96x96_int8_fs_p50_fs", "Res. 96 + prune 50%",  96, 1_245_610,  37.28, 1_581_040),
    ("96x96_int8_fs_p31_fs", "Res. 96 + prune 31%",  96,   752_586,  25.47,   995_568),
]


def load(prefix, kind):
    f = RESULTS / f"{prefix}__{kind}.json"
    return json.loads(f.read_text()) if f.exists() else None


def nums(values):
    a = np.array([v for v in values if isinstance(v, (int, float))], dtype=float)
    return a[np.isfinite(a)]


def sessions_with_data(results):
    return [s for s in (results or {}).get("sessions", []) if s.get("data")]


def idle_power(session):
    xs = nums([session.get("startingIdlePower"), session.get("endingIdlePower")])
    return float(xs.mean()) if xs.size else None


def latency_energy(results):
    """Pooled and per-session numbers for one latency/energy file."""
    sess = sessions_with_data(results)
    if not sess:
        return None

    def e2e(d):
        return (d.get("preprocessingTime") or np.nan) + (d.get("modelInference") or np.nan)

    def net(d, p):
        if p is None or d.get("energyUsed") is None or d.get("modelInference") is None:
            return np.nan
        return d["energyUsed"] - p * d["modelInference"] / 1000.0

    per = []
    for s in sess:
        p = idle_power(s)
        per.append({
            "n": len(s["data"]),
            "closed": s.get("endedAt") is not None,
            "e2e": nums([e2e(d) for d in s["data"]]),
            "energy": nums([d.get("energyUsed") for d in s["data"]]),
            "net": nums([net(d, p) for d in s["data"]]),
            "idle": p,
        })
    e2e_all = np.concatenate([p["e2e"] for p in per])
    energy_all = np.concatenate([p["energy"] for p in per])
    net_all = np.concatenate([p["net"] for p in per])

    mem = [s.get("modelPeakMemoryKB") for s in sess if s.get("modelPeakMemoryKB") is not None]
    mem_kb = max(mem) if mem else None
    if mem_kb is not None and mem_kb > 100_000:   # very old firmware sent bytes
        mem_kb /= 1024.0

    return {
        "n": int(e2e_all.size),
        "sessions": len(per),
        "open_sessions": sum(not p["closed"] for p in per),
        "p50": float(np.percentile(e2e_all, 50)),
        "p99": float(np.percentile(e2e_all, 99)),
        "energy": float(energy_all.mean()),
        "net": float(net_all.mean()) if net_all.size else None,
        "idle": float(np.mean([p["idle"] for p in per if p["idle"] is not None])),
        # Spread across sessions: range of the per-session values.
        "p50_sess": [float(np.percentile(p["e2e"], 50)) for p in per],
        "p99_sess": [float(np.percentile(p["e2e"], 99)) for p in per],
        "energy_sess": [float(p["energy"].mean()) for p in per],
        "net_sess": [float(p["net"].mean()) for p in per if p["net"].size],
        "mem_kb": mem_kb,
    }


def accuracy(results):
    sess = sessions_with_data(results)
    if not sess:
        return None
    per = [nums([d.get("mnae") for d in s["data"]]) for s in sess]
    allv = np.concatenate(per)
    # PCK@0.2 (percent of keypoints within 0.2 palm sizes). Only runs made
    # after the website started recording it have it; None otherwise.
    pck_per = [nums([d.get("pck20") for d in s["data"]]) for s in sess]
    pck_all = np.concatenate(pck_per)
    return {
        "n": int(allv.size),
        "p50": float(np.percentile(allv, 50)),
        "p50_sess": [float(np.percentile(v, 50)) for v in per],
        "pck20": float(pck_all.mean()) if pck_all.size else None,
        "pck20_sess": [float(v.mean()) for v in pck_per if v.size],
    }


def spread(values):
    return max(values) - min(values) if len(values) > 1 else None


def fmt(v, digits=1):
    return "—" if v is None else f"{v:.{digits}f}"


def build_rows():
    rows = []
    for prefix, label, res, params, macs, size in CONFIGS:
        le = latency_energy(load(prefix, "latency_energy"))
        acc = accuracy(load(prefix, "accuracy"))
        if le is None:
            print(f"!! {prefix}: no latency/energy data")
        elif le["open_sessions"]:
            print(f"!! {prefix}: {le['open_sessions']} session(s) never finished "
                  f"(n = {le['n']} instead of 400)")
        if acc is None:
            print(f"!! {prefix}: no accuracy data")
        rows.append({"prefix": prefix, "label": label, "res": res,
                     "params": params, "macs": macs, "size_kb": size / 1024,
                     "le": le, "acc": acc})
    return rows


TABLE_HEADER = [
    "Configuration", "Input\n(px)", "Params\n(M)", "MACs\n(M)", "Size\n(KB)", "Peak RAM\n(KB)",
    "MNAE P50\n(%)", "PCK@0.2\n(%)", "Latency P50\n(ms)", "Latency P99\n(ms)",
    "Energy/inf.\n(mJ)", "Idle power\n(mW)", "Net energy/inf.\n(mJ)",
    "Spread P50\nlat. (ms)", "Spread\nenergy (mJ)",
]


def table_cells(r):
    le, acc = r["le"] or {}, r["acc"] or {}
    return [
        r["label"], f"{r['res']}", f"{r['params'] / 1e6:.2f}", f"{r['macs']:.1f}",
        f"{r['size_kb']:.0f}", fmt(le.get("mem_kb"), 0),
        fmt(acc.get("p50"), 2), fmt(acc.get("pck20"), 1),
        fmt(le.get("p50"), 1), fmt(le.get("p99"), 1),
        fmt(le.get("energy"), 1), fmt(le.get("idle"), 0), fmt(le.get("net"), 1),
        fmt(spread(le["p50_sess"]) if le else None, 1),
        fmt(spread(le["energy_sess"]) if le else None, 1),
    ]


def write_csv(rows):
    with open(OUT / "results_table.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow([h.replace("\n", " ") for h in TABLE_HEADER] + ["n latency", "n accuracy"])
        for r in rows:
            w.writerow(table_cells(r) + [(r["le"] or {}).get("n", ""), (r["acc"] or {}).get("n", "")])


# Shortened table: just the headline metrics. Measured columns show
# "value (spread)", where spread = max - min of the two sessions' values.
SHORT_HEADER = [
    "Configuration", "Compute\n(MMACs)", "MNAE P50\n(%) (spread)", "Latency P50\n(ms) (spread)",
    "Latency P99\n(ms) (spread)", "Net energy/inf.\n(mJ) (spread)",
    "File size\n(KB)", "Peak RAM\n(KB)",
]


def with_spread(value, sessions, digits):
    if value is None:
        return "—"
    s = spread(sessions or [])
    return fmt(value, digits) if s is None else f"{value:.{digits}f} ({s:.{digits}f})"


def short_table_cells(r):
    le, acc = r["le"] or {}, r["acc"] or {}
    return [
        r["label"], f"{r['macs']:.1f}",
        with_spread(acc.get("p50"), acc.get("p50_sess"), 2),
        with_spread(le.get("p50"), le.get("p50_sess"), 1),
        with_spread(le.get("p99"), le.get("p99_sess"), 1),
        with_spread(le.get("net"), le.get("net_sess"), 1),
        f"{r['size_kb']:.0f}", fmt(le.get("mem_kb"), 0),
    ]


def draw_table(rows, header=TABLE_HEADER, cells_of=table_cells, name="results_table",
               width=7.16):   # 7.16 in = IEEE text width, 3.5 in = one column
    cells = [cells_of(r) for r in rows]
    fig, ax = plt.subplots(figsize=(width, 0.2 * (len(rows) + 2)))
    ax.axis("off")
    t = ax.table(cellText=cells, colLabels=header, loc="center", cellLoc="center")
    t.auto_set_font_size(False)
    t.set_fontsize(6)
    t.auto_set_column_width(list(range(len(header))))
    for (row, col), cell in t.get_celld().items():
        cell.set_linewidth(0.4)
        if row == 0:
            cell.set_height(cell.get_height() * 1.8)
            cell.set_text_props(weight="bold")
            cell.set_facecolor("#eeeeee")
        if col == 0 and row > 0:
            cell.set_text_props(ha="left")
            cell._loc = "left"
    for ext in ("png", "pdf"):
        fig.savefig(OUT / f"{name}.{ext}", dpi=300, bbox_inches="tight", pad_inches=0.02)
    plt.close(fig)


def draw_tradeoff(rows):
    pts = [r for r in rows if r["le"] and r["acc"]]
    fig, (a1, a2, a3) = plt.subplots(1, 3, figsize=(7.16, 2.5))
    markers = "osD^v<>"

    def xval(r, key):
        return r[key] if key in r else r["le"][key]

    for ax, key, target, xlabel in (
        (a1, "p99", LATENCY_TARGET_MS, "End-to-end latency P99 (ms)"),
        (a2, "mem_kb", RAM_TARGET_KB, "Peak model RAM (KB)"),
        (a3, "size_kb", SIZE_TARGET_KB, "INT8 model size (KB)"),
    ):
        for i, r in enumerate(pts):
            x = xval(r, key)
            if x is None:
                continue
            ax.scatter(x, r["acc"]["p50"], marker=markers[i % len(markers)], s=24,
                       label=r["label"], zorder=3)
        ax.set_xscale("log")
        xs = [xval(r, key) for r in pts if xval(r, key) is not None]
        lo, hi = min(xs + [target]) * 0.75, max(xs + [target]) * 1.3
        ax.set_xlim(lo, hi)
        ax.axvline(target, color="k", ls="--", lw=0.8)
        ax.axhline(MNAE_FLOOR, color="k", ls=":", lw=0.8)
        # Target region: left of the constraint, below the accuracy floor.
        ax.fill_between([lo, target], 0, MNAE_FLOOR, color="tab:green", alpha=0.10, zorder=0)
        ticks = [t for t in (200, 300, 500, 1000, 2000, 3000) if lo <= t <= hi]
        ax.xaxis.set_major_locator(FixedLocator(ticks))
        ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{v:g}"))
        ax.xaxis.set_minor_formatter(NullFormatter())
        ax.set_xlabel(xlabel, fontsize=7)
        ax.set_ylabel("MNAE P50 (%)", fontsize=7)
        ax.tick_params(labelsize=6)
        ax.grid(True, which="both", lw=0.3, alpha=0.5)
        ax.set_ylim(0, MNAE_FLOOR * 1.25)

    a1.set_title(f"(a) P99 latency ≤ {LATENCY_TARGET_MS:.0f} ms", fontsize=7)
    a2.set_title(f"(b) peak RAM ≤ {RAM_TARGET_KB:.0f} KB", fontsize=7)
    a3.set_title(f"(c) model size ≤ {SIZE_TARGET_KB:.0f} KB", fontsize=7)
    for ax in (a2, a3):
        ax.set_ylabel("")
    handles, labels = a1.get_legend_handles_labels()
    fig.legend(handles, labels, loc="lower center", ncol=4, fontsize=6, frameon=False)
    fig.tight_layout(rect=(0, 0.13, 1, 1), w_pad=0.6)
    for ext in ("png", "pdf"):
        fig.savefig(OUT / f"tradeoff.{ext}", dpi=300, bbox_inches="tight")
    plt.close(fig)


def main():
    OUT.mkdir(exist_ok=True)
    rows = build_rows()
    write_csv(rows)
    draw_table(rows)
    draw_table(rows, SHORT_HEADER, short_table_cells, "results_table_short", width=3.5)
    draw_tradeoff(rows)

    print()
    print(" | ".join(h.replace("\n", " ") for h in TABLE_HEADER))
    for r in rows:
        print(" | ".join(table_cells(r)))
    print("\nPer-session values (for the spread):")
    for r in rows:
        le, acc = r["le"], r["acc"]
        if le:
            print(f"  {r['label']:<22} P50 lat {', '.join(f'{v:.1f}' for v in le['p50_sess'])} ms | "
                  f"P99 lat {', '.join(f'{v:.1f}' for v in le['p99_sess'])} ms | "
                  f"energy {', '.join(f'{v:.1f}' for v in le['energy_sess'])} mJ | "
                  f"idle {le['idle']:.0f} mW")
        if acc:
            print(f"  {'':<22} MNAE P50 {', '.join(f'{v:.2f}' for v in acc['p50_sess'])} %")
    print(f"\nWrote {OUT}")


if __name__ == "__main__":
    main()
