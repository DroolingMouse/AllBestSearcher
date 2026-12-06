"""从 v2 校准的 JSONL 生成统计图和汇总。需要 numpy 和 matplotlib。"""
import argparse
import json
from collections import Counter
from itertools import combinations
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np

ARMS = ("no_community", "with_community")
ARM_LABELS = ("无社区反馈", "有社区反馈")
TIERS = ("low", "mid", "high")
TIER_LABELS = ("低档", "中档", "高档")
COLORS = ("#1c578f", "#137565")


def read_data(path):
    with path.open(encoding="utf-8") as stream:
        design, *runs = [json.loads(line) for line in stream if line.strip()]
    groups = sorted(item["group"] for item in design["drafts"])
    first = np.full((len(groups), 3, 2, 5), np.nan)
    recovered = first.copy()
    seen = set()
    for run in runs:
        index = (groups.index(run["group"]), TIERS.index(run["tier"]),
                 ARMS.index(run["arm"]), run["repeat"] - 1)
        if not run.get("recovery"):
            assert index not in seen
            seen.add(index)
        if run["status"] == "valid":
            scores = recovered if run.get("recovery") else first
            scores[index] = run["score"]
    assert len(seen) == first.size == 300
    return groups, runs, first, np.where(np.isfinite(first), first, recovered)


def valid_mean(row):
    x = row[np.isfinite(row)]
    return float(x.mean()) if x.size else float("nan")


def icc_absolute(data):
    n, k = data.shape
    if n < 2:
        return None
    grand = data.mean()
    row_means = data.mean(axis=1, keepdims=True)
    col_means = data.mean(axis=0, keepdims=True)
    ms_row = k * ((row_means - grand) ** 2).sum() / (n - 1)
    ms_col = n * ((col_means - grand) ** 2).sum() / (k - 1)
    ms_error = ((data - row_means - col_means + grand) ** 2).sum() / ((n - 1) * (k - 1))
    denom = ms_row + (k - 1) * ms_error + k * (ms_col - ms_error) / n
    return float((ms_row - ms_error) / denom) if denom else None


def arm_metrics(arr):
    flat = arr.reshape(-1, 5)
    full = flat[np.isfinite(flat).all(axis=1)]
    mixed = pairs = agree = drafts_with_repeats = 0
    for row in flat:
        sides = row[np.isfinite(row)] >= 60
        if sides.size >= 2:
            drafts_with_repeats += 1
            mixed += bool(sides.any() and not sides.all())
        for a, b in combinations(sides, 2):
            pairs += 1
            agree += int(a == b)
    means = np.apply_along_axis(valid_mean, 2, arr)
    usable_groups = means[np.isfinite(means).all(axis=1)]
    return {
        "valid": int(np.isfinite(arr).sum()),
        "complete_drafts": len(full),
        "icc": icc_absolute(full),
        "icc_within_tier": [
            {"n": len(complete), "icc": icc_absolute(complete)}
            for block in arr.transpose(1, 0, 2) for complete in (block[np.isfinite(block).all(axis=1)],)
        ],
        "same_side": agree,
        "pairs": pairs,
        "mixed": mixed,
        "drafts_with_repeats": drafts_with_repeats,
        "cross_tier_ordered": int(((np.diff(usable_groups, axis=1)) > 0).all(axis=1).sum()),
        "cross_tier_groups": len(usable_groups),
        "tier_means": [valid_mean(x) for x in means.T]
    }


def pair_metrics(arr, seed=30198):
    left, right = arr[:, :, 0, :], arr[:, :, 1, :]
    common = np.isfinite(left) & np.isfinite(right)
    left_means = np.apply_along_axis(valid_mean, 2, np.where(common, left, np.nan))
    right_means = np.apply_along_axis(valid_mean, 2, np.where(common, right, np.nan))
    diff = right_means - left_means
    p = diff[np.isfinite(diff)]
    n_pairs = int(common.sum())
    flip = np.isfinite(diff) & ((left_means >= 60) != (right_means >= 60))
    # 按主题聚类重抽样。主题高、中、低三份草稿一起保留。
    sums, counts = np.nansum(diff, axis=1), np.isfinite(diff).sum(axis=1)
    picks = np.random.default_rng(seed).integers(0, len(sums), size=(20000, len(sums)))
    totals, blocks = sums[picks].sum(axis=1), counts[picks].sum(axis=1)
    boot = totals[blocks > 0] / blocks[blocks > 0]
    avg, sd = float(p.mean()), float(p.std(ddof=1))
    return {
        "n": len(p), "complete_repeat_pairs": n_pairs,
        "exact_repeat_pairs": int(np.count_nonzero(common & (left == right))),
        "mean_difference": avg, "bias_ci": np.quantile(boot, [.025, .975]).tolist(),
        "sd_difference": sd, "mean_absolute_difference": float(np.abs(p).mean()),
        "descriptive_limits": [avg - 1.96 * sd, avg + 1.96 * sd],
        "draft_mean_flips": int(flip.sum()),
        "repeat_flips": int(np.count_nonzero(common & ((left >= 60) != (right >= 60)))),
    }, left_means, right_means, flip


def plots(folder, dataset, first, left, right, flip, paired):
    plt.rcParams.update({
        "font.family": "sans-serif",
        "font.sans-serif": ["Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "DejaVu Sans"],
        "axes.unicode_minus": False, "axes.spines.top": False, "axes.spines.right": False,
        "text.color": "#182a36", "axes.labelcolor": "#182a36"
    })

    fig, (ax, bx) = plt.subplots(1, 2, figsize=(11.2, 4.8), layout="constrained")
    fig.suptitle("图 1｜评分有效率与草稿质量档位", fontsize=15, weight="bold")
    for arm in range(2):
        valid_start = np.isfinite(first[:, :, arm]).sum()
        valid_final = np.isfinite(dataset[:, :, arm]).sum()
        ax.barh(arm, valid_start, color=COLORS[arm], height=.5)
        ax.barh(arm, valid_final - valid_start, left=valid_start, color="#d8aa4e", height=.5)
        ax.barh(arm, 150 - valid_final, left=valid_final, color="#e6e9ec", height=.5)
        ax.text(valid_start / 2, arm, f"首轮 {valid_start}", color="white", ha="center", va="center")
        ax.text(153, arm, f"{valid_final}/150", va="center")
        for tier in range(3):
            vals = np.apply_along_axis(valid_mean, 1, dataset[:, tier, arm])
            jitter = np.linspace(-.05, .05, len(vals))
            bx.scatter(tier + (arm - .5) * .25 + jitter, vals, color=COLORS[arm],
                       marker="o" if arm == 0 else "s", s=35, alpha=.82,
                       label=ARM_LABELS[arm] if tier == 0 else None)
    ax.set(yticks=[0, 1], yticklabels=ARM_LABELS, xlim=(0, 178), xlabel="原定每组 150 个评分单元",
           title="深色为首轮有效，金色为补测恢复")
    ax.invert_yaxis()
    bx.axhline(60, color="#b54a53", linestyle="--", lw=1.2, label="60 分线")
    bx.set(xticks=range(3), xticklabels=TIER_LABELS, ylim=(-3, 103),
           ylabel="每份草稿的可用均分", title="每个点代表一份草稿")
    bx.legend(loc="lower right", frameon=False)
    fig.savefig(folder / "以答代考v2-图1-评分有效率与质量档位.png", dpi=180)
    plt.close(fig)

    fig, (ax, bx) = plt.subplots(1, 2, figsize=(11.2, 4.8), layout="constrained")
    fig.suptitle("图 2｜同草稿的社区反馈开关对照", fontsize=15, weight="bold")
    for i in range(3):
        ok = np.isfinite(left[:, i])
        ax.scatter(left[ok, i], right[ok, i], s=42, marker="os^"[i], label=TIER_LABELS[i], alpha=.82)
    if flip.any():
        ax.scatter(left[flip], right[flip], s=105, facecolor="none", edgecolor="#b0444d", label="跨过 60 分")
    ax.plot([0, 100], [0, 100], color="#8393a3", lw=1, ls="--")
    ax.axvline(60, color="#b54a53", lw=1, alpha=.55)
    ax.axhline(60, color="#b54a53", lw=1, alpha=.55)
    ax.set(xlim=(-3, 103), ylim=(-3, 103), xlabel="无社区反馈均分", ylabel="有社区反馈均分",
           title=f"按共同有效轮次配对 · {paired['n']} 份")
    ax.legend(frameon=False)
    bx.scatter((left + right) / 2, right - left, color=COLORS[1], s=36, alpha=.75)
    bx.axhline(paired["mean_difference"], color=COLORS[0], lw=1.5, label="平均差")
    for i, limit in enumerate(paired["descriptive_limits"]):
        bx.axhline(limit, color="#8393a3", ls="--", lw=1, label="描述性一致性界限" if i == 0 else None)
    bx.set(xlabel="两组均分的平均", ylabel="有 − 无社区反馈（分）", title="配对差值图")
    bx.legend(frameon=False, loc="best")
    fig.savefig(folder / "以答代考v2-图2-社区反馈配对对照.png", dpi=180)
    plt.close(fig)

    fig, (ax, bx) = plt.subplots(1, 2, figsize=(11.2, 4.8), layout="constrained")
    fig.suptitle("图 3｜重复评分波动与临界判定", fontsize=15, weight="bold")
    for arm in range(2):
        near_counts = []
        for tier in range(3):
            repeats = dataset[:, tier, arm]
            stds = [r[np.isfinite(r)].std(ddof=1) for r in repeats if np.isfinite(r).sum() >= 2]
            ax.scatter(tier + (arm - .5) * .28 + np.linspace(-.05, .05, len(stds)),
                       stds, c=COLORS[arm], marker="o" if arm == 0 else "s", alpha=.77,
                       label=ARM_LABELS[arm] if tier == 0 else None)
            near_counts.append(np.count_nonzero(np.isfinite(repeats) & (np.abs(repeats - 60) <= 4)))
        bars = bx.bar(np.arange(3) + (arm - .5) * .32, near_counts, .32, color=COLORS[arm], label=ARM_LABELS[arm])
        bx.bar_label(bars, padding=3)
    ax.set(xticks=range(3), xticklabels=TIER_LABELS, ylabel="草稿内样本标准差（分）", title="每份草稿至少两次有效评分")
    bx.set(xticks=range(3), xticklabels=TIER_LABELS, ylabel="临界区的有效评分次数", ylim=(0, 55), title="56–64 分区间 · 未观察到草稿内过线分歧")
    ax.legend(frameon=False)
    bx.legend(frameon=False)
    fig.savefig(folder / "以答代考v2-图3-重复性与过线分歧.png", dpi=180)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("--out", type=Path, default=Path("docs"))
    args = parser.parse_args()
    _, runs, first, dataset = read_data(args.data)
    paired, left, right, flip = pair_metrics(dataset)
    initial_paired, *_ = pair_metrics(first)
    plots(args.out, dataset, first, left, right, flip, paired)
    feedback = Counter((bool(r.get("recovery")), r["feedback"]) for r in runs if r["arm"] == "with_community")
    summary = {
        "first": [arm_metrics(first[:, :, arm]) for arm in range(2)],
        "final": [arm_metrics(dataset[:, :, arm]) for arm in range(2)],
        "first_paired": initial_paired,
        "paired": paired,
        "feedback": {str(key): count for key, count in feedback.items()},
        "calls": dict(Counter("recovery" if r.get("recovery") else "initial" for r in runs))
    }
    print(json.dumps(summary, indent=2))
