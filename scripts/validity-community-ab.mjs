// 以答代考 · community 对照实验（A/B 配对）：注入「该问题下的知乎回答摘要」前后，评分是否系统性偏移。
//
// 设计（pilot）：
//   样本 = 全部 10 份中档草稿（60 分线所在区，信息量最大）；两臂 = noCommunity / withCommunity；
//   每臂 K=3，温度 [0.2, 0.4, 0.6]（线上 GRADE_TEMPERATURES 口径）；共 10 × 2 × 3 = 60 次 DeepSeek 调用。
//
// 额度护栏（question_answers 与问题发现共用每日 100 次额度）：
//   1. --search        用 zhihuSearch（搜索额度独立且充足）为每道题找问题页 URL，规则匹配 + 人工过目，零问题发现额度；
//   2. --build-fixture 对每个 URL 调 questionAnswers 恰好一次，{status, items, total} 原样落盘 fixture；
//   3. 默认评分模式   两臂全部从 fixture 读取（--use-fixture 默认开启），评分循环内零知乎调用，可反复重跑；
//   4. status !== 'ok' 或 items 为空的题剔除并记录原因，不用空摘要凑数；
//   5. 开跑前打印额度，问题发现剩余 < 30 中止；前后额度快照写入输出 meta。
//
// 用法：
//   node scripts/validity-community-ab.mjs --search          # 搜索并挑问题页 URL（零额度消耗）
//   node scripts/validity-community-ab.mjs --build-fixture   # 拉取回答摘要落盘（消耗 10 次问题发现额度）
//   node scripts/validity-community-ab.mjs [--smoke] [--concurrency=6]
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatJSON } from '../server/deepseek.js';
import { personaSystem, realQuizGradePrompt } from '../server/prompts.js';
import { zhihuSearch, questionAnswers, zhihuQuota, canonicalQuestionUrl } from '../server/zhihu.js';
import { DRAFT_GROUPS } from './validity-drafts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = path.join(ROOT, 'scripts', 'fixtures');
const PICKS = path.join(FIXTURE_DIR, 'question-picks.json');
const FIXTURE = path.join(FIXTURE_DIR, 'community-fixtures.json');
const OUT = path.join(ROOT, 'docs', '以答代考信度校准-community对照.json');

const TEMPS = [0.2, 0.4, 0.6]; // 线上 GRADE_TEMPERATURES 口径
const ARMS = ['noCommunity', 'withCommunity'];
const PASS_THRESHOLD = 60;
const T_CRIT_BY_N = { 6: 2.571, 7: 2.447, 8: 2.365, 9: 2.306, 10: 2.262 }; // t(0.975, df=n-1)
const SMOKE = process.argv.includes('--smoke');
const CONCURRENCY = Number(
  process.argv.find((a) => a.startsWith('--concurrency='))?.split('=')[1]
) || 6;

// 中档草稿（60 分线所在区）
const drafts = DRAFT_GROUPS.map((g) => ({
  id: `${g.id}m`,
  group: g.id,
  domain: g.domain,
  stage: g.stage,
  question: g.question,
  answer: g.drafts.mid
}));

const printQuota = async (tag) => {
  const q = await zhihuQuota();
  if (!q) return null;
  const row = q.find((it) => it.apiId === 'question_discovery');
  const search = q.find((it) => it.apiId === 'zhihu_search');
  console.log(`[额度${tag}] 问题发现剩余 ${row?.remaining}/${row?.total}；知乎搜索剩余 ${search?.remaining}/${search?.total}`);
  return q;
};

/* ---------------- 标题相似度（字符二元组 Dice） ---------------- */

function dice(a, b) {
  const norm = (s) => String(s).replace(/\s*[-–—]\s*知乎\s*$/, '').replace(/[\s，。？?！!·、「」』『]/g, '');
  const sa = norm(a);
  const sb = norm(b);
  if (sa.length < 2 || sb.length < 2) return 0;
  const grams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
    return set;
  };
  const ga = grams(sa);
  const gb = grams(sb);
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter += 1;
  return (2 * inter) / (ga.size + gb.size);
}

/* ---------------- --search：选问题页 URL（零问题发现额度） ---------------- */

async function searchPicks() {
  await printQuota('·搜索前');
  const picks = [];
  for (const d of drafts) {
    const res = await zhihuSearch(d.question.title, { count: 8 });
    const seen = new Set();
    const cands = (res.items || [])
      .map((it) => ({
        title: String(it.title || '').replace(/\s*[-–—]\s*知乎\s*$/, '').trim(),
        url: canonicalQuestionUrl(it.url),
        votes: Number(it.votes) || 0
      }))
      .filter((c) => c.url && !seen.has(c.url) && seen.add(c.url))
      .map((c) => ({ ...c, dice: dice(d.question.title, c.title) }))
      .sort((a, b) => b.dice - a.dice)
      .slice(0, 3);
    const best = cands[0] || null;
    picks.push({
      id: d.id,
      domain: d.domain,
      queryTitle: d.question.title,
      questionUrl: best?.url || '',
      matchedTitle: best?.title || '',
      matchDice: best ? Math.round(best.dice * 1000) / 1000 : 0,
      top3: cands.map((c) => ({ title: c.title, url: c.url, dice: Math.round(c.dice * 1000) / 1000, votes: c.votes }))
    });
    console.log(`${best ? '✅' : '❌'} ${d.id} ${d.domain}：dice=${picks.at(-1).matchDice} ← ${best ? best.title : '（无问题页候选）'}`);
  }
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.writeFileSync(PICKS, JSON.stringify({ generatedAt: new Date().toISOString(), picks }, null, 2), 'utf8');
  const okCount = picks.filter((p) => p.questionUrl).length;
  console.log(`\n[完成] ${okCount}/${picks.length} 道题找到问题页候选 → ${path.relative(ROOT, PICKS)}（请人工过目后再跑 --build-fixture）`);
}

/* ---------------- --build-fixture：questionAnswers 恰好一次/题 ---------------- */

async function buildFixture() {
  if (!fs.existsSync(PICKS)) {
    console.error('未找到 question-picks.json，请先运行 --search');
    process.exit(1);
  }
  const picks = JSON.parse(fs.readFileSync(PICKS, 'utf8')).picks.filter((p) => p.questionUrl);
  const quotaBefore = await printQuota('·拉取前');
  const qd = quotaBefore?.find((it) => it.apiId === 'question_discovery');
  if (qd && qd.remaining < 30) {
    console.error(`问题发现剩余 ${qd.remaining} < 30，按护栏中止`);
    process.exit(1);
  }
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });

  const entries = {};
  for (const p of picks) {
    // 每道题恰好调用一次（问题发现族额度）；返回 {status, items, total} 原样落盘
    const community = await questionAnswers(p.questionUrl, { limit: 8 });
    const usable = community.status === 'ok' && Array.isArray(community.items) && community.items.length > 0;
    entries[p.id] = {
      domain: p.domain,
      queryTitle: p.queryTitle,
      matchedTitle: p.matchedTitle,
      matchDice: p.matchDice,
      questionUrl: p.questionUrl,
      excluded: usable ? null : `status=${community.status}，items=${community.items?.length ?? 0} 条，原因：${community.message || '无可用回答摘要'}`,
      community: {
        status: community.status,
        items: community.items,
        total: community.total,
        ...(community.cachedAt != null ? { cachedAt: community.cachedAt } : {}),
        ...(community.message ? { message: community.message } : {})
      }
    };
    console.log(`${usable ? '✅' : '⚠️'} ${p.id} ${community.status}：${community.items.length} 条摘要 ← ${p.questionUrl}`);
  }
  const quotaAfter = await printQuota('·拉取后');
  const fixture = {
    meta: {
      builtAt: new Date().toISOString(),
      note: 'questionAnswers 返回的 {status, items, total} 原样落盘；excluded 非 null 的题不参与 A/B',
      quotaBefore,
      quotaAfter
    },
    drafts: entries
  };
  fs.writeFileSync(FIXTURE, JSON.stringify(fixture, null, 2), 'utf8');
  const usable = Object.values(entries).filter((e) => !e.excluded).length;
  console.log(`\n[完成] ${usable}/${Object.keys(entries).length} 道题可用 → ${path.relative(ROOT, FIXTURE)}`);
}

/* ---------------- 评分（与 realquiz.js gradeOnce 同构，community 来自 fixture） ---------------- */

const strList = (list, max, len) => (Array.isArray(list) ? list : []).map((s) => String(s).slice(0, len)).slice(0, max);

async function gradeOnce(draft, temperature, community) {
  const out = await chatJSON({
    system: personaSystem('知乎回答预审官', '按知乎社区的回答标准为学生草稿做预审。只输出 json。'),
    user: realQuizGradePrompt({ stage: draft.stage, question: draft.question, answer: draft.answer, community }),
    temperature,
    timeoutMs: 180000
  });
  const src = Array.isArray(out.topicScores) ? out : { ...out.overall, overall: out.overall };
  const raw = src.overall?.score;
  if (!Number.isFinite(Number(raw))) throw new Error('评审输出缺少 overall.score');
  return {
    score: Math.max(0, Math.min(100, Math.round(Number(raw)))),
    publishReady: Boolean(src.publishReady),
    topicCount: Array.isArray(src.topicScores) ? src.topicScores.length : 0,
    communityDiff: {
      covered: strList(src.communityDiff?.covered, 4, 80),
      missing: strList(src.communityDiff?.missing, 4, 80),
      increment: String(src.communityDiff?.increment || '').slice(0, 160)
    }
  };
}

/* ---------------- 统计工具 ---------------- */

const meanOf = (l) => l.reduce((a, b) => a + b, 0) / l.length;
function sampleVar(l) {
  if (l.length < 2) return null;
  const m = meanOf(l);
  return l.reduce((a, b) => a + (b - m) ** 2, 0) / (l.length - 1);
}
const sampleStd = (l) => (l.length < 2 ? null : Math.sqrt(sampleVar(l)));
const round3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
const INCREMENT_PLACEHOLDER = '暂无可对照的社区回答';

function computeSummary(rows) {
  const usable = rows.filter((r) => r.arms?.noCommunity?.runs?.length >= 2 && r.arms?.withCommunity?.runs?.length >= 2);
  const n = usable.length;
  const deltas = usable.map((r) => meanOf(r.arms.withCommunity.runs.map((x) => x.score)) - meanOf(r.arms.noCommunity.runs.map((x) => x.score)));
  const dBar = meanOf(deltas);
  const sdDelta = sampleStd(deltas);
  const tPair = sdDelta ? dBar / (sdDelta / Math.sqrt(n)) : null;
  const crit = T_CRIT_BY_N[n] ?? 2.262;
  const significant = tPair != null ? Math.abs(tPair) > crit : null;

  const armStat = (arm) => {
    const sigmas = usable.map((r) => sampleStd(r.arms[arm].runs.map((x) => x.score))).filter((s) => s != null);
    const rmsSigma = Math.sqrt(meanOf(sigmas.map((s) => s ** 2)));
    const cvs = usable.map((r) => {
      const scores = r.arms[arm].runs.map((x) => x.score);
      const m = meanOf(scores);
      const s = sampleStd(scores);
      return s == null ? 0 : s / Math.max(m, 1);
    });
    const scores = usable.flatMap((r) => r.arms[arm].runs.map((x) => x.score));
    return {
      rmsSigma: round3(rmsSigma),
      meanCv: round3(meanOf(cvs)),
      distinctScores: [...new Set(scores)].sort((a, b) => a - b),
      inVacuumBand: scores.filter((s) => s >= 43 && s <= 57).length
    };
  };

  const diffRate = (field) => {
    const runs = usable.flatMap((r) => r.arms.withCommunity.runs);
    if (field === 'increment') {
      const hit = runs.filter((x) => x.communityDiff.increment && x.communityDiff.increment !== INCREMENT_PLACEHOLDER).length;
      return { nonEmpty: hit, total: runs.length, rate: round3(hit / runs.length) };
    }
    const hit = runs.filter((x) => Array.isArray(x.communityDiff[field]) && x.communityDiff[field].length > 0).length;
    return { nonEmpty: hit, total: runs.length, rate: round3(hit / runs.length) };
  };

  const flips = usable
    .filter((r) => (meanOf(r.arms.withCommunity.runs.map((x) => x.score)) >= PASS_THRESHOLD) !== (meanOf(r.arms.noCommunity.runs.map((x) => x.score)) >= PASS_THRESHOLD))
    .map((r) => ({
      id: r.id,
      domain: r.domain,
      noMean: round3(meanOf(r.arms.noCommunity.runs.map((x) => x.score))),
      withMean: round3(meanOf(r.arms.withCommunity.runs.map((x) => x.score))),
      flip: `${meanOf(r.arms.noCommunity.runs.map((x) => x.score)) >= PASS_THRESHOLD ? '通过' : '未通过'} → ${meanOf(r.arms.withCommunity.runs.map((x) => x.score)) >= PASS_THRESHOLD ? '通过' : '未通过'}`
    }));

  return {
    n,
    paired: {
      deltas: deltas.map(round3),
      dBar: round3(dBar),
      sdDelta: round3(sdDelta),
      t: tPair == null ? null : Math.round(tPair * 1000) / 1000,
      df: n - 1,
      critical: crit,
      significant,
      sign: {
        up: deltas.filter((d) => d > 0).length,
        down: deltas.filter((d) => d < 0).length,
        flat: deltas.filter((d) => d === 0).length
      }
    },
    arms: { noCommunity: armStat('noCommunity'), withCommunity: armStat('withCommunity') },
    flips,
    communityDiffAvailability: {
      covered: diffRate('covered'),
      missing: diffRate('missing'),
      increment: diffRate('increment')
    }
  };
}

/* ---------------- 默认模式：A/B 评分 ---------------- */

async function runAB() {
  if (!fs.existsSync(FIXTURE)) {
    console.error('未找到 community-fixtures.json，请先运行 --search 与 --build-fixture');
    process.exit(1);
  }
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const usable = [];
  const excluded = [];
  for (const d of drafts) {
    const e = fixture.drafts[d.id];
    if (!e || e.excluded) {
      excluded.push(`${d.id}：${e?.excluded || 'fixture 缺条目'}`);
      continue;
    }
    usable.push({ ...d, questionUrl: e.questionUrl, communityItemCount: e.community.items.length, fixtureCommunity: e.community });
  }
  console.log(`[A/B] 可用 ${usable.length}/${drafts.length} 份中档草稿 × 2 臂 × ${TEMPS.length} 温度 = ${usable.length * ARMS.length * TEMPS.length} 次调用；并发 ${CONCURRENCY}`);
  for (const line of excluded) console.log(`[剔除] ${line}`);
  const quotaBefore = await printQuota('·评分前');
  if (usable.length === 0) {
    console.error('没有可用草稿，退出');
    process.exit(1);
  }

  if (SMOKE) {
    console.log(`[smoke] 只评 ${usable[0].id} × 2 臂 × t=0.4，共 2 次调用`);
  }

  const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const doneMap = new Map(); // `${id}:${arm}:${temp}` -> run
  for (const d of prev?.drafts || []) {
    for (const arm of ARMS) {
      for (const run of d.arms?.[arm]?.runs || []) {
        if (run.error == null && Number.isFinite(run.score)) doneMap.set(`${d.id}:${arm}:${run.temperature}`, run);
      }
    }
  }

  const tasks = [];
  for (const d of usable) {
    d.arms = d.arms || {};
    for (const arm of ARMS) {
      for (const t of TEMPS) {
        const existing = doneMap.get(`${d.id}:${arm}:${t}`);
        if (existing) {
          d.arms = d.arms || {};
          d.arms[arm] = d.arms[arm] || { runs: [] };
          d.arms[arm].runs.push(existing);
        } else if (!SMOKE || (d.id === usable[0].id && t === 0.4)) {
          tasks.push({ draft: d, arm, temperature: t });
        }
      }
    }
  }
  console.log(`[A/B] 断点续跑命中 ${doneMap.size}，本次待跑 ${tasks.length}`);

  let completed = 0;
  const startedAt = Date.now();
  function save(quotaAfter) {
    const doc = {
      meta: {
        generatedAt: new Date().toISOString(),
        model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
        temperatures: TEMPS,
        arms: ARMS,
        fixturePath: 'scripts/fixtures/community-fixtures.json',
        quotaBefore,
        quotaAfter: quotaAfter || null,
        questions: Object.fromEntries(usable.map((d) => [d.id, { questionUrl: d.questionUrl, communityItemCount: d.communityItemCount }])),
        excluded,
        note: '两臂评分全部读取 fixture，评分循环内零知乎接口调用；community 归一化与线上 gradeOnce 一致（covered/missing ≤4×80 字，increment ≤160 字）'
      },
      drafts: usable.map((d) => ({
        id: d.id,
        domain: d.domain,
        question: d.question.title,
        questionUrl: d.questionUrl,
        communityItemCount: d.communityItemCount,
        arms: Object.fromEntries(ARMS.map((arm) => [arm, { runs: (d.arms?.[arm]?.runs || []).sort((a, b) => a.temperature - b.temperature) }]))
      })),
      summary: computeSummary(usable)
    };
    fs.writeFileSync(OUT, JSON.stringify(doc, null, 2), 'utf8');
  }

  const queue = [...tasks];
  async function worker() {
    while (queue.length) {
      const task = queue.shift();
      const t0 = Date.now();
      try {
        const community = task.arm === 'withCommunity' ? task.draft.fixtureCommunity : undefined;
        const res = await gradeOnce(task.draft, task.temperature, community);
        task.draft.arms = task.draft.arms || {};
        task.draft.arms[task.arm] = task.draft.arms[task.arm] || { runs: [] };
        task.draft.arms[task.arm].runs.push({ temperature: task.temperature, ...res, error: null, latencyMs: Date.now() - t0 });
        process.stdout.write(`[${String(++completed).padStart(3)}/${tasks.length}] ${task.draft.id} ${task.arm} t=${task.temperature} → ${res.score}（${((Date.now() - t0) / 1000).toFixed(1)}s）\n`);
      } catch (err) {
        task.draft.arms = task.draft.arms || {};
        task.draft.arms[task.arm] = task.draft.arms[task.arm] || { runs: [] };
        task.draft.arms[task.arm].runs.push({ temperature: task.temperature, score: null, publishReady: null, communityDiff: null, error: String(err?.message || err), latencyMs: Date.now() - t0 });
        completed += 1;
        console.warn(`[失败] ${task.draft.id} ${task.arm} t=${task.temperature}：${err?.message || err}`);
      }
      save(null);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length || 1) }, () => worker()));
  const quotaAfter = await printQuota('·评分后');
  save(quotaAfter);

  const failed = usable.flatMap((d) => ARMS.flatMap((arm) => (d.arms?.[arm]?.runs || []).filter((r) => r.error != null).map((r) => `${d.id}:${arm}@${r.temperature}`)));
  console.log(`\n[完成] 用时 ${((Date.now() - startedAt) / 1000).toFixed(0)}s；成功 ${tasks.length - failed.length}/${tasks.length}${failed.length ? `；失败（重跑自动补齐）：${failed.join(', ')}` : ''}`);

  const s = computeSummary(usable);
  console.log('\n===== 配对结论 =====');
  console.log(`n=${s.n}；Δ̄ = ${s.paired.dBar}，SD(Δ) = ${s.paired.sdDelta}，t(${s.paired.df}) = ${s.paired.t}（临界 ±${s.paired.critical}，${s.paired.significant ? '显著' : '不显著'}）；符号分布 升${s.paired.sign.up}/降${s.paired.sign.down}/平${s.paired.sign.flat}`);
  console.log(`噪声：noCommunity RMS(σ)=${s.arms.noCommunity.rmsSigma}，meanCV=${s.arms.noCommunity.meanCv}；withCommunity RMS(σ)=${s.arms.withCommunity.rmsSigma}，meanCV=${s.arms.withCommunity.meanCv}`);
  console.log(`判定翻转 ${s.flips.length} 份：${s.flips.map((f) => `${f.id} ${f.flip}`).join('；') || '无'}`);
  console.log(`communityDiff 非空率：covered ${s.communityDiffAvailability.covered.nonEmpty}/${s.communityDiffAvailability.covered.total}；missing ${s.communityDiffAvailability.missing.nonEmpty}/${s.communityDiffAvailability.missing.total}；increment ${s.communityDiffAvailability.increment.nonEmpty}/${s.communityDiffAvailability.increment.total}`);
  console.log(`粒度：withCommunity 离散值 ${s.arms.withCommunity.distinctScores.length} 个 ${JSON.stringify(s.arms.withCommunity.distinctScores)}；落入 43–57 真空带 ${s.arms.withCommunity.inVacuumBand} 次`);
}

const mode = process.argv.includes('--search') ? 'search' : process.argv.includes('--build-fixture') ? 'build' : 'ab';
if (mode === 'search') await searchPicks();
else if (mode === 'build') await buildFixture();
else await runAB();
