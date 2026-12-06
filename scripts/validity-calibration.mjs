// 以答代考 · 评分信度/效度离线校准（方法见 docs/archive/以答代考评分信度效度方法-AI辅助生成.md §八）
//
// 设计：30 份草稿（10 主题 × 高/中/低 3 档）× K=5 次独立评审（温度 0.2~0.6 去相关），
// 评分调用逐字复用线上管线（server/deepseek.js 的 chatJSON + server/prompts.js 的
// personaSystem + realQuizGradePrompt，与 realquiz.js 的 gradeOnce 同构），不传 community
// （走「暂无回答摘要，按通用标准评判」分支），共 150 次 DeepSeek 调用。
//
// 用法：
//   node scripts/validity-calibration.mjs                 # 全量跑（支持断点续跑）
//   node scripts/validity-calibration.mjs --smoke         # 只跑 1 份草稿 × 1 个温度，验证链路
//   node scripts/validity-calibration.mjs --concurrency=8 # 调并发（默认 6）
//
// 输出：docs/以答代考信度校准-原始数据.json（明细 + 每份 mean/σ/CV + 汇总统计），失败的任务
// 重跑时自动补齐（已成功的按 draftId+temperature 跳过）。
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatJSON } from '../server/deepseek.js';
import { personaSystem, realQuizGradePrompt } from '../server/prompts.js';
import { DRAFT_GROUPS, TEMPERATURES } from './validity-drafts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs', '以答代考信度校准-原始数据.json');
const PASS_THRESHOLD = 60;
const T_CRIT_DF4 = 2.776; // t(0.975, df=4)，K=5 评审的 95% CI
const SMOKE = process.argv.includes('--smoke');
const CONCURRENCY = Number(
  process.argv.find((a) => a.startsWith('--concurrency='))?.split('=')[1]
) || 6;

const TIER_LABEL = { high: '高', mid: '中', low: '低' };

/* ---------------- 数据集展开 ---------------- */

const drafts = [];
for (const g of DRAFT_GROUPS) {
  for (const tier of ['high', 'mid', 'low']) {
    drafts.push({
      id: `${g.id}${tier[0]}`,
      group: g.id,
      domain: g.domain,
      tier,
      tierLabel: TIER_LABEL[tier],
      stage: g.stage,
      question: g.question,
      answer: g.drafts[tier],
      wordCount: g.drafts[tier].replace(/\s+/g, '').length,
      runs: []
    });
  }
}

/* ---------------- 单次评审（与 realquiz.js gradeOnce 同构） ---------------- */

async function gradeOnce(draft, temperature) {
  const out = await chatJSON({
    system: personaSystem('知乎回答预审官', '按知乎社区的回答标准为学生草稿做预审。只输出 json。'),
    user: realQuizGradePrompt({ stage: draft.stage, question: draft.question, answer: draft.answer }),
    temperature,
    timeoutMs: 180000
  });
  // 字段下沉兜底：模型偶发把字段嵌进 overall 里（少一个外层闭合括号），与线上 gradeOnce 一致
  const src = Array.isArray(out.topicScores) ? out : { ...out.overall, overall: out.overall };
  const raw = src.overall?.score;
  if (!Number.isFinite(Number(raw))) throw new Error('评审输出缺少 overall.score');
  return {
    score: Math.max(0, Math.min(100, Math.round(Number(raw)))),
    publishReady: Boolean(src.publishReady),
    topicCount: Array.isArray(src.topicScores) ? src.topicScores.length : 0
  };
}

/* ---------------- 统计工具（口径与 realquiz.js / 方法文档一致） ---------------- */

const meanOf = (l) => l.reduce((a, b) => a + b, 0) / l.length;
function sampleVar(l) {
  if (l.length < 2) return null;
  const m = meanOf(l);
  return l.reduce((a, b) => a + (b - m) ** 2, 0) / (l.length - 1);
}
const sampleStd = (l) => (l.length < 2 ? null : Math.sqrt(sampleVar(l)));
const round3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
const round2 = (v) => (v == null ? null : Math.round(v * 100) / 100);

// Spearman 秩相关（平均秩处理并列）
function spearman(xs, ys) {
  const rank = (arr) => {
    const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const r = Array(arr.length);
    let i = 0;
    while (i < idx.length) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j += 1;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k += 1) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs);
  const ry = rank(ys);
  const mx = meanOf(rx);
  const my = meanOf(ry);
  const num = rx.reduce((a, v, i) => a + (v - mx) * (ry[i] - my), 0);
  const den = Math.sqrt(rx.reduce((a, v) => a + (v - mx) ** 2, 0) * ry.reduce((a, v) => a + (v - my) ** 2, 0));
  return den === 0 ? null : num / den;
}

// 2×2 Cohen κ：raters 是同一批条目上两位「评审」（布尔判定）
function kappa2x2(pairs) {
  const n = pairs.length;
  const pA = pairs.filter((p) => p[0]).length / n;
  const pB = pairs.filter((p) => p[1]).length / n;
  const po = pairs.filter((p) => p[0] === p[1]).length / n;
  const pe = pA * pB + (1 - pA) * (1 - pB);
  if (Math.abs(1 - pe) < 1e-12) return po >= 1 ? 1 : 0;
  return (po - pe) / (1 - pe);
}

/* ---------------- 汇总统计 ---------------- */

function computeStats(rows) {
  const valid = rows.filter((r) => r.runs.length >= 2);
  const perDraft = valid.map((r) => {
    const scores = r.runs.map((x) => x.score);
    const m = meanOf(scores);
    const sigma = sampleStd(scores);
    const cv = sigma != null ? sigma / Math.max(m, 1) : null;
    const ci = sigma != null ? T_CRIT_DF4 * (sigma / Math.sqrt(scores.length)) : null;
    const edge = ci != null && m - ci < PASS_THRESHOLD && m + ci >= PASS_THRESHOLD;
    const yes = r.runs.filter((x) => x.publishReady).length;
    return {
      id: r.id,
      group: r.group,
      domain: r.domain,
      tier: r.tierLabel,
      wordCount: r.wordCount,
      k: scores.length,
      runs: scores,
      publishReadyVotes: r.runs.map((x) => (x.publishReady ? 1 : 0)),
      publishReadyMajority: yes > scores.length / 2,
      mean: Math.round(m * 100) / 100,
      sigma: round3(sigma),
      cv: round3(cv),
      min: Math.min(...scores),
      max: Math.max(...scores),
      range: Math.max(...scores) - Math.min(...scores),
      mad: round3(meanOf(scores.map((s) => Math.abs(s - m)))),
      ciHalf: round2(ci),
      edge
    };
  });

  // ---- 噪声底 / 信度（方法文档 §一、§二）----
  const sigmaSq = perDraft.filter((d) => d.sigma != null).map((d) => d.sigma ** 2);
  const noiseFloorK5 = Math.sqrt(meanOf(sigmaSq)); // σ̂_w = √(mean σ²)
  const betweenVar = sampleVar(perDraft.map((d) => d.mean)); // σ̂²_between
  const snr = betweenVar / noiseFloorK5 ** 2;
  const r1 = betweenVar / (betweenVar + noiseFloorK5 ** 2);
  const brown = (k) => (k * r1) / (1 + (k - 1) * r1);

  // 生产 K=3 配置子集（温度 0.2/0.4/0.6）
  const prodRows = rows
    .map((r) => ({ ...r, runs: r.runs.filter((x) => [0.2, 0.4, 0.6].includes(x.temperature)) }))
    .filter((r) => r.runs.length === 3);
  const sigma3 = prodRows.map((r) => sampleStd(r.runs.map((x) => x.score)) ** 2);
  const noiseFloorK3 = Math.sqrt(meanOf(sigma3));
  const r1k3 = betweenVar / (betweenVar + noiseFloorK3 ** 2);

  // ---- CV 分档（方法文档质量门：<8% 优秀；8~15% 可接受；>15% 不可信）----
  const cvBuckets = {
    excellent: perDraft.filter((d) => d.cv < 0.08).length,
    acceptable: perDraft.filter((d) => d.cv >= 0.08 && d.cv <= 0.15).length,
    unreliable: perDraft.filter((d) => d.cv > 0.15).length
  };

  // ---- known-groups：分档区分 ----
  const tierStat = {};
  for (const tier of ['high', 'mid', 'low']) {
    const list = perDraft.filter((d) => d.tier === TIER_LABEL[tier]);
    tierStat[TIER_LABEL[tier]] = {
      n: list.length,
      mean: round2(meanOf(list.map((d) => d.mean))),
      meanSigma: round3(meanOf(list.map((d) => d.sigma))),
      min: Math.min(...list.map((d) => d.mean)),
      max: Math.max(...list.map((d) => d.mean)),
      wordMean: Math.round(meanOf(list.map((d) => d.wordCount)))
    };
  }
  // 单因素 ANOVA（组间 2 df / 组内 27 df；F 临界值 0.05 ≈ 3.35）
  const grand = meanOf(perDraft.map((d) => d.mean));
  const ssb = Object.values(tierStat).reduce(
    (a, t) => a + t.n * (t.mean - grand) ** 2, 0
  );
  const ssw = perDraft.reduce(
    (a, d) => a + (tierStat[d.tier].mean - d.mean) ** 2, 0
  );
  const msb = ssb / 2;
  const msw = ssw / (perDraft.length - 3);
  const anovaF = msw === 0 ? null : round2(msb / msw);

  // 跨档配对区分率：同主题内 高>中 / 高>低 / 中>低 是否按均分成立（10 主题 × 3 对 = 30 对）
  const byGroup = new Map();
  for (const d of perDraft) {
    if (!byGroup.has(d.group)) byGroup.set(d.group, {});
    byGroup.get(d.group)[d.tier] = d;
  }
  let pairsTotal = 0;
  let pairsCorrect = 0;
  const pairDetail = { 高中: [0, 0], 高低: [0, 0], 中低: [0, 0] };
  for (const g of byGroup.values()) {
    for (const [a, b, key] of [['高', '中', '高中'], ['高', '低', '高低'], ['中', '低', '中低']]) {
      if (!g[a] || !g[b]) continue;
      pairsTotal += 1;
      const ok = g[a].mean > g[b].mean;
      if (ok) pairsCorrect += 1;
      pairDetail[key][0] += ok ? 1 : 0;
      pairDetail[key][1] += 1;
    }
  }

  // Cohen's d：合并三档的组内方差（对均分的方差取平均开根）作分母
  const tierVar = Object.keys(TIER_LABEL).map((tier) => {
    const list = perDraft.filter((d) => d.tier === TIER_LABEL[tier]).map((d) => d.mean);
    return sampleVar(list);
  });
  const pooled = Math.sqrt(meanOf(tierVar.filter((v) => v != null)));
  const cohensD = (a, b) => round2((tierStat[a].mean - tierStat[b].mean) / pooled);

  // ---- 决策一致性：score≥60 二值化 / publishReady 的跨次一致性（run 两两配对 × 30 份）----
  const decisionPairs = [];
  const readyPairs = [];
  for (const r of valid) {
    for (let i = 0; i < r.runs.length; i += 1) {
      for (let j = i + 1; j < r.runs.length; j += 1) {
        decisionPairs.push([r.runs[i].score >= PASS_THRESHOLD, r.runs[j].score >= PASS_THRESHOLD]);
        readyPairs.push([r.runs[i].publishReady, r.runs[j].publishReady]);
      }
    }
  }
  const decisionKappa = kappa2x2(decisionPairs);
  const decisionAgree = decisionPairs.filter((p) => p[0] === p[1]).length / decisionPairs.length;
  const readyKappa = kappa2x2(readyPairs);
  const readyAgree = readyPairs.filter((p) => p[0] === p[1]).length / readyPairs.length;

  // ---- 长度偏置检查：r(得分, 字数)（方法文档 §四 known-groups 判别检查）----
  const lengthRhoOverall = spearman(perDraft.map((d) => d.mean), perDraft.map((d) => d.wordCount));
  const lengthRhoByTier = {};
  for (const tier of Object.keys(TIER_LABEL)) {
    const list = perDraft.filter((d) => d.tier === TIER_LABEL[tier]);
    lengthRhoByTier[TIER_LABEL[tier]] = round3(
      spearman(list.map((d) => d.mean), list.map((d) => d.wordCount))
    );
  }

  return {
    perDraft,
    noise: {
      noiseFloorK5: round3(noiseFloorK5),
      betweenSd: round3(Math.sqrt(betweenVar)),
      snr: round2(snr),
      r1: round3(r1),
      rK3: round3(brown(3)),
      rK5: round3(brown(5)),
      noiseFloorK3Prod: round3(noiseFloorK3),
      r1K3Prod: round3(r1k3)
    },
    cvBuckets,
    tiers: {
      stats: tierStat,
      anovaF,
      anovaCritical: 3.35,
      pairs: { total: pairsTotal, correct: pairsCorrect, rate: round3(pairsCorrect / pairsTotal), detail: pairDetail },
      cohensD: { 高中: cohensD('高', '中'), 高低: cohensD('高', '低'), 中低: cohensD('中', '低') }
    },
    consistency: {
      decisionAgree: round3(decisionAgree),
      decisionKappa: round3(decisionKappa),
      readyAgree: round3(readyAgree),
      readyKappa: round3(readyKappa)
    },
    lengthBias: { rhoOverall: round3(lengthRhoOverall), rhoByTier: lengthRhoByTier },
    edge: {
      count: perDraft.filter((d) => d.edge).length,
      rate: round3(perDraft.filter((d) => d.edge).length / perDraft.length),
      unreliableCount: perDraft.filter((d) => d.cv > 0.15).length
    }
  };
}

/* ---------------- 断点续跑 ---------------- */

function loadCheckpoint() {
  if (!fs.existsSync(OUT)) return null;
  try {
    return JSON.parse(fs.readFileSync(OUT, 'utf8'));
  } catch {
    return null;
  }
}

/* ---------------- 主流程 ---------------- */

const prev = loadCheckpoint();
const doneMap = new Map(); // `${id}@${temp}` -> run
if (prev?.drafts) {
  for (const d of prev.drafts) {
    for (const run of d.runs || []) {
      if (run.error == null && Number.isFinite(run.score)) doneMap.set(`${d.id}@${run.temperature}`, run);
    }
  }
}

const tasks = [];
for (const d of drafts) {
  for (const t of TEMPERATURES) {
    const existing = doneMap.get(`${d.id}@${t}`);
    if (existing) {
      d.runs.push(existing);
    } else if (!SMOKE || (d.id === drafts[0].id && t === 0.3)) {
      tasks.push({ draft: d, temperature: t });
    }
  }
}

// SMOKE 模式只保留第一份草稿的数据，避免输出文件半新半旧
if (SMOKE) {
  const first = drafts[0];
  console.log(`[smoke] 只评 ${first.id}（${first.domain}/${first.tierLabel}）@ t=0.3，1 次调用`);
} else {
  console.log(
    `[校准] 共 ${drafts.length} 份草稿 × ${TEMPERATURES.length} 温度 = ${drafts.length * TEMPERATURES.length} 次评审；` +
    `断点续跑命中 ${doneMap.size}，本次待跑 ${tasks.length}；并发 ${CONCURRENCY}`
  );
}

let completed = 0;
const startedAt = Date.now();
async function worker(queue) {
  while (queue.length) {
    const task = queue.shift();
    const t0 = Date.now();
    try {
      const res = await gradeOnce(task.draft, task.temperature);
      task.draft.runs.push({ temperature: task.temperature, ...res, error: null, latencyMs: Date.now() - t0 });
      process.stdout.write(
        `[${String(++completed).padStart(3)}/${tasks.length}] ${task.draft.id} t=${task.temperature} → ${res.score}（${((Date.now() - t0) / 1000).toFixed(1)}s）\n`
      );
    } catch (err) {
      task.draft.runs.push({ temperature: task.temperature, score: null, publishReady: null, error: String(err?.message || err), latencyMs: Date.now() - t0 });
      completed += 1;
      console.warn(`[失败] ${task.draft.id} t=${task.temperature}：${err?.message || err}`);
    }
    save();
  }
}

function save() {
  const doc = {
    meta: {
      generatedAt: new Date().toISOString(),
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
      base: '复用线上管线：chatJSON + personaSystem（知乎回答预审官）+ realQuizGradePrompt；不传 community（按通用标准评审）',
      temperatures: TEMPERATURES,
      drafts: drafts.length,
      runsExpected: drafts.length * TEMPERATURES.length,
      passThreshold: PASS_THRESHOLD,
      ciNote: '95% CI 用 t(0.975, df=k-1)；σ 为样本标准差（n-1）；CV = σ / max(mean, 1)，与线上 gradeRealAnswer 口径一致'
    },
    drafts: drafts.map((d) => ({
      id: d.id,
      group: d.group,
      domain: d.domain,
      tier: d.tierLabel,
      question: d.question.title,
      wordCount: d.wordCount,
      runs: d.runs.sort((a, b) => a.temperature - b.temperature)
    }))
  };
  if (!SMOKE) {
    doc.summary = computeStats(drafts);
  }
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 2), 'utf8');
}

const queue = [...tasks];
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker(queue)));
save();

const failed = drafts.flatMap((d) => d.runs.filter((r) => r.error != null).map((r) => `${d.id}@${r.temperature}`));
const elapsed = ((Date.now() - startedAt) / 1000).toFixed(0);
console.log(`\n[完成] 本次用时 ${elapsed}s；成功 ${tasks.length - failed.length}/${tasks.length}${failed.length ? `；失败 ${failed.length}（重跑本脚本自动补齐）：${failed.join(', ')}` : ''}`);

if (!SMOKE) {
  const s = computeStats(drafts);
  console.log('\n===== 汇总 =====');
  console.log(`噪声底 σ̂_w(K=5) = ${s.noise.noiseFloorK5}；组间 SD = ${s.noise.betweenSd}；SNR = ${s.noise.snr}`);
  console.log(`信度 r₁ = ${s.noise.r1}；Spearman-Brown：r₃ = ${s.noise.rK3}，r₅ = ${s.noise.rK5}`);
  console.log(`生产 K=3 配置：σ̂_w = ${s.noise.noiseFloorK3Prod}，r₁ = ${s.noise.r1K3Prod}`);
  console.log(`CV 分档：<8% 优秀 ${s.cvBuckets.excellent}；8~15% 可接受 ${s.cvBuckets.acceptable}；>15% 不可信 ${s.cvBuckets.unreliable}`);
  for (const [t, st] of Object.entries(s.tiers.stats)) {
    console.log(`档位 ${t}: mean=${st.mean}（${st.min}~${st.max}），平均σ=${st.meanSigma}，平均字数=${st.wordMean}`);
  }
  console.log(`ANOVA F(2,27) = ${s.tiers.anovaF}（临界 3.35）；跨档区分率 = ${s.tiers.pairs.correct}/${s.tiers.pairs.total} = ${s.tiers.pairs.rate}`);
  console.log(`Cohen's d：高-中=${s.tiers.cohensD['高中']}，高-低=${s.tiers.cohensD['高低']}，中-低=${s.tiers.cohensD['中低']}`);
  console.log(`决策一致性：score≥60 agree=${s.consistency.decisionAgree} κ=${s.consistency.decisionKappa}；publishReady agree=${s.consistency.readyAgree} κ=${s.consistency.readyKappa}`);
  console.log(`长度偏置：整体 ρ=${s.lengthBias.rhoOverall}；分档内 ${JSON.stringify(s.lengthBias.rhoByTier)}`);
  console.log(`边缘判分（95% CI 跨 60 分线）：${s.edge.count}/${s.perDraft.length} = ${s.edge.rate}`);
}
