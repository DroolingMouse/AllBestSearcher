# 以答代考 · 「分数 × 噪声」散点图（信度校准口径）
# 数据源：docs/以答代考信度校准-原始数据.json（scripts/validity-calibration.mjs 产出）
# 用法：python scripts/render-validity-chart.py
#
# 图示口径约定：
# - 噪声底双线：2.83（K=5 校准口径）实线 / 3.05（K=3 线上口径）虚线；线上行为推算一律用 3.05
# - 边缘带 [52.4, 67.6]：按线上 K=3、σ̂_w=3.05、t(0.975, df=2)=4.303，CI 半宽 ≈ ±7.58
# - 评分器只产出 14 个离散分值，43–57 分区间零命中（x 轴刻度即真实出现过的分值）
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.patches import Patch

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "docs" / "以答代考信度校准-原始数据.json"
OUT = ROOT / "docs" / "以答代考信度校准-分数噪声散点图.png"

plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei"]
plt.rcParams["axes.unicode_minus"] = False

with open(DATA, encoding="utf-8") as f:
    doc = json.load(f)

rows = []
for d in doc["drafts"]:
    scores = [r["score"] for r in d["runs"] if r.get("score") is not None]
    if len(scores) < 2:
        continue
    m = sum(scores) / len(scores)
    s2 = sum((x - m) ** 2 for x in scores) / (len(scores) - 1)
    s = s2 ** 0.5
    rows.append({"id": d["id"], "tier": d["tier"], "mean": m, "sigma": s, "cv": s / max(m, 1)})

# 完全重合的点做确定性横向抖动（含 9 个 σ=0 的点，保证可数）
seen = {}
for r in sorted(rows, key=lambda p: (p["mean"], p["sigma"])):
    key = (round(r["mean"], 4), round(r["sigma"], 4))
    n = seen.get(key, 0)
    seen[key] = n + 1
    r["x"] = r["mean"] + (n - (seen[key] - 1) / 2) * 0.9 if n else r["mean"]

noise_k5 = doc.get("summary", {}).get("noise", {}).get("noiseFloorK5", 2.834)  # K=5 校准口径；线上 K=3 口径为 noiseFloorK3Prod = 3.05
noise_k3 = doc.get("summary", {}).get("noise", {}).get("noiseFloorK3Prod", 3.05)
sigma_max = max(r["sigma"] for r in rows)
Y_MAX = max(7.2, sigma_max * 1.3)
X_MIN, X_MAX = 10, 90

# 评分器实际产出过的离散分值（x 轴刻度直接展示，43–57 真空带一目了然）
OBSERVED_SCORES = sorted({r["score"] for d in doc["drafts"] for r in d["runs"] if r.get("score") is not None})

TIER_STYLE = {
    "高": dict(color="#2e7d32", marker="o", label="高档草稿"),
    "中": dict(color="#f59e0b", marker="s", label="中档草稿"),
    "低": dict(color="#c62828", marker="^", label="低档草稿"),
}
# CV>15% 的离群点标签改为「编号-档位」形式，避免末位小写 l 与 1/I 混淆
ID_LABEL = {r["id"]: f"{r['id'][:-1]}-{r['tier']}" for r in rows}

fig, ax = plt.subplots(figsize=(11.5, 7.2), dpi=150)

# 线上 K=3 边缘区：CI 半宽 = 4.303 × 3.05 / √3 ≈ 7.58 → 均分落在 [52.4, 67.6] 即跨 60 分线
EDGE_LO = round(60 - 4.303 * noise_k3 / (3 ** 0.5), 1)
EDGE_HI = round(60 + 4.303 * noise_k3 / (3 ** 0.5), 1)
ax.axvspan(EDGE_LO, EDGE_HI, color="#f59e0b", alpha=0.10, zorder=0)

# CV 等值射线（σ = CV·mean）
for cv, style, color in [(0.08, ":", "#9ca3af"), (0.15, "--", "#6b7280")]:
    ax.plot([X_MIN, X_MAX], [cv * X_MIN, cv * X_MAX], linestyle=style, color=color, linewidth=1.2, alpha=0.9)

ax.axvline(60, color="#374151", linewidth=1.4, linestyle="-.", alpha=0.85)
ax.text(60.7, Y_MAX * 0.86, "60 分通过线", color="#374151", fontsize=10, rotation=90, va="top")

# 噪声底双线：K=5 校准口径（实线深色） / K=3 线上口径（虚线浅色）
ax.axhline(noise_k5, color="#1d4ed8", linewidth=1.3, linestyle="-", alpha=0.8)
ax.axhline(noise_k3, color="#60a5fa", linewidth=1.3, linestyle="--", alpha=0.8)

for tier, st in TIER_STYLE.items():
    pts = [r for r in rows if r["tier"] == tier]
    ax.scatter(
        [p["x"] for p in pts],
        [p["sigma"] for p in pts],
        s=75,
        alpha=0.88,
        edgecolors="white",
        linewidths=0.8,
        color=st["color"],
        marker=st["marker"],
        zorder=3,
    )

# CV > 15% 的点标注（全部为低档）
for r in rows:
    if r["cv"] > 0.15:
        ax.annotate(ID_LABEL[r["id"]], (r["x"], r["sigma"]), textcoords="offset points",
                    xytext=(7, 5), fontsize=8.5, color="#111827", zorder=4)

# 边缘区注记：9/30 落入，全部为中档
n_edge = sum(1 for r in rows if EDGE_LO <= r["mean"] <= EDGE_HI)
ax.text(60, Y_MAX * 0.99, f"边缘区 {EDGE_LO}~{EDGE_HI}：{n_edge}/30 落入\n（全部为中档）",
        ha="center", va="top", fontsize=9, color="#92400e")

# 43–57 真空带提示
ax.text(50, Y_MAX * 0.16, "43–57 分零命中\n（真空带）", ha="center", va="bottom",
        fontsize=9, color="#6b7280", style="italic")

ax.set_xlim(X_MIN, X_MAX)
ax.set_ylim(0, Y_MAX)
ax.set_xticks(OBSERVED_SCORES)
ax.tick_params(axis="x", labelsize=8.5)
ax.set_xlabel("均分（同一草稿 5 次独立评审的平均分；x 轴刻度 = 评分器实际产出过的分值）", fontsize=10.5)
ax.set_ylabel("标准差（评审噪声，越靠上噪声越大）", fontsize=11)
ax.set_title("「以答代考」评分信度校准：分数 × 噪声散点（30 份草稿 × 5 次评审，DeepSeek deepseek-chat）",
             fontsize=13, pad=12)
ax.grid(alpha=0.25, linewidth=0.6)

handles = [
    Line2D([], [], linestyle="", marker=st["marker"], color=st["color"], markersize=9, label=st["label"])
    for st in TIER_STYLE.values()
] + [
    Patch(facecolor="#f59e0b", alpha=0.18, edgecolor="none", label=f"线上 K=3 边缘区（±7.58，{EDGE_LO}~{EDGE_HI}）"),
    Line2D([], [], linestyle="-", color="#1d4ed8", linewidth=1.3, label=f"噪声底 {noise_k5}（K=5 校准口径）"),
    Line2D([], [], linestyle="--", color="#60a5fa", linewidth=1.3, label=f"噪声底 {noise_k3}（K=3 线上口径）"),
    Line2D([], [], linestyle=":", color="#9ca3af", linewidth=1.2, label="CV = 8%（自一致性达标线）"),
    Line2D([], [], linestyle="--", color="#6b7280", linewidth=1.2, label="CV = 15%（自一致性门）"),
    Line2D([], [], linestyle="-.", color="#374151", linewidth=1.3, label="60 分通过线"),
]
ax.legend(handles=handles, loc="upper right", fontsize=8.6, framealpha=0.92)

note = (
    f"n = {len(rows)} 份草稿 × K = 5 次评审，共 {len(rows) * 5} 次 DeepSeek 调用\n"
    "评分器仅产出 14 个离散值；43–57 分区间零命中（图中 x∈[43,57] 无点）\n"
    "CV 射线以下为评审自一致性达标区（CV = σ/均分，非外部效度）\n"
    "σ=0 的重叠点沿横向微抖以便可数"
)
ax.text(0.99, 0.02, note, transform=ax.transAxes, ha="right", va="bottom",
        fontsize=9, color="#374151",
        bbox=dict(boxstyle="round,pad=0.45", fc="#f9fafb", ec="#d1d5db"))

fig.tight_layout()
fig.savefig(OUT, bbox_inches="tight")
print(f"已生成 {OUT}（{len(rows)} 个点；边缘区落点 {n_edge}/30；离散分值 {len(OBSERVED_SCORES)} 个：{OBSERVED_SCORES}）")
