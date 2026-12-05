// 以答代考：AI 提炼关键词 → 知乎「问题发现 + 搜索」并行检索真实问题 → AI 从严选题；
// 用户写回答草稿后由 AI 按知乎回答标准预审（对照该问题下的社区回答摘要），
// 边缘判分再请知乎直答做第二裁判。检索结果走 zhihu.js 的 24h 缓存层。
import { chatJSON, AIError } from './deepseek.js';
import {
  personaSystem,
  realQuizKeywordsPrompt,
  realQuizSelectPrompt,
  realQuizGradePrompt,
  SECOND_JUDGE_SYSTEM,
  realQuizSecondJudgePrompt
} from './prompts.js';
import { zhihuSearch, questionRecommend, zhidaChat, canonicalQuestionUrl } from './zhihu.js';

const QUESTION_URL_RE = /zhihu\.com\/question\//;

// 从多路检索结果中归并"问题页"候选（最多 16 条供选题）。
// 搜索返回的多是回答页，统一归一到问题页 /question/<qid>：以答代考要答的是问题本身，
// 同一问题下的多条回答也随之去重；标题去掉搜索结果带的「 - 知乎」后缀
function collectCandidates(lists) {
  const seen = new Set();
  const out = [];
  for (const items of lists) {
    for (const it of items || []) {
      const url = canonicalQuestionUrl(it.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({
        title: String(it.title || '').replace(/\s*[-–—]\s*知乎\s*$/, '').trim().slice(0, 120),
        url,
        votes: Number(it.votes) || 0
      });
    }
  }
  return out.slice(0, 16);
}

// 为阶段挑选知乎真题：AI 关键词 → 并行检索（问题发现 + 知乎搜索）→ AI 从严选题。
// 关键词与选题每次都有随机性，空结果的概率不低——空了自动换一组关键词重走一轮（检索层有缓存，不重复计费）
export async function findStageQuestions(stage, goal) {
  const first = await findOnce(stage, goal);
  if (first.status === 'ok') return first;
  const second = await findOnce(stage, goal);
  return second.status === 'ok'
    ? second
    : { ...second, message: `${second.message}（已自动重试一轮仍无合适真题）` };
}

async function findOnce(stage, goal) {
  const kw = await chatJSON({
    system: personaSystem('选题策划', '擅长把知识点翻译成普通人会在知乎上提的真实问题。只输出 json。'),
    user: realQuizKeywordsPrompt({ stage, goal }),
    temperature: 0.7,
    timeoutMs: 60000
  });
  const keywords = (Array.isArray(kw.keywords) ? kw.keywords : [])
    .map((s) => String(s || '').trim().slice(0, 30))
    .filter(Boolean)
    .slice(0, 3);

  const tasks = [
    questionRecommend(keywords[0] || stage.name, { count: 10 }),
    ...keywords.map((k) => zhihuSearch(k, { count: 8 }))
  ];
  const results = await Promise.allSettled(tasks);
  const lists = results.filter((r) => r.status === 'fulfilled').map((r) => r.value.items);
  const failed = results.filter((r) => r.status === 'rejected');
  if (lists.length === 0) {
    throw new AIError(failed[0]?.reason?.message || '知乎接口暂时不可用，请稍后再试');
  }
  const candidates = collectCandidates(lists);
  if (candidates.length === 0) {
    return {
      status: 'empty',
      questions: [],
      keywords,
      message: '这次没有检索到适合以答代考的知乎问题，可以稍后再试，或先用「看山出题式 / 自然聊天式」测验。'
    };
  }

  const sel = await chatJSON({
    system: personaSystem('真题选题官', '从真实知乎问题中为学生挑选适合自测的题目，宁缺毋滥。只输出 json。'),
    user: realQuizSelectPrompt({ stage, goal, candidates }),
    temperature: 0.3,
    timeoutMs: 60000
  });
  const byUrl = new Map(candidates.map((c) => [c.url.split('?')[0], c]));
  const picks = (Array.isArray(sel.picks) ? sel.picks : [])
    .filter((p) => p?.title && QUESTION_URL_RE.test(String(p.url || '')))
    .map((p) => {
      const base = byUrl.get(String(p.url).split('?')[0]);
      return {
        title: String(p.title).slice(0, 120),
        url: String(p.url),
        topic: String(p.topic || '').slice(0, 40),
        why: String(p.why || '').slice(0, 80),
        votes: base?.votes || 0
      };
    })
    .slice(0, 5);
  if (picks.length === 0) {
    return {
      status: 'empty',
      questions: [],
      keywords,
      message: '检索到的问题都不太适合用来测这个阶段的知识点，可稍后重试，或先用其他测验方式。'
    };
  }
  return { status: 'ok', questions: picks, keywords, message: '' };
}

/* ---------------- 评分统计（L1 置信区间） ---------------- */

// t 临界值表（双尾 0.05，df = k−1）
const T_CRITICAL = { 2: 12.706, 3: 3.182, 4: 2.776, 5: 2.571 };
const GRADE_TEMPERATURES = [0.2, 0.4, 0.6]; // 多温去相关，让 K 次评分真实反映噪声
const PASS_THRESHOLD = 60;
// 第二裁判（知乎直答）：只在主评审置信区间跨越通过线时调用——直答额度每日 100 次，
// 而 K=3 的 t 临界值达 3.18，边缘判分并不罕见。请求层失败（鉴权/额度/超时）后熔断 5 分钟，
// 避免额度耗尽时每次边缘判分都白等一轮
const SECOND_JUDGE_ENABLED = !['0', 'false', 'off'].includes(String(process.env.ZHIDA_SECOND_JUDGE ?? '').toLowerCase());
const SECOND_JUDGE_COOLDOWN_MS = 5 * 60 * 1000;
let secondJudgeDownUntil = 0;

function meanOf(list) {
  return list.reduce((a, b) => a + b, 0) / list.length;
}

function sampleStd(list) {
  if (list.length < 2) return null;
  const m = meanOf(list);
  return Math.sqrt(list.reduce((a, b) => a + (b - m) ** 2, 0) / (list.length - 1));
}

const clampScore = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const strList = (list, max, len) => (Array.isArray(list) ? list : []).map((s) => String(s).slice(0, len)).slice(0, max);

// 单次评审：调 DeepSeek 并归一化（温度区分以估计评审噪声）
async function gradeOnce(stage, question, answer, temperature, community) {
  const out = await chatJSON({
    system: personaSystem('知乎回答预审官', '按知乎社区的回答标准为学生草稿做预审。只输出 json。'),
    user: realQuizGradePrompt({ stage, question, answer, community }),
    temperature,
    timeoutMs: 180000
  });
  // 解析兜底：模型偶发把 topicScores/strengths 等字段嵌进 overall 里（少一个外层闭合括号），
  // 括号配平修复后会得到这种形态——把字段提升回顶层
  const src = Array.isArray(out.topicScores) ? out : { ...out.overall, overall: out.overall };
  return {
    score: clampScore(src.overall?.score),
    summary: String(src.overall?.summary || '').slice(0, 400),
    topicScores: (Array.isArray(src.topicScores) ? src.topicScores : []).map((t) => ({
      topic: String(t.topic || '').slice(0, 40),
      score: clampScore(t.score),
      comment: String(t.comment || '').slice(0, 120)
    })),
    strengths: (Array.isArray(src.strengths) ? src.strengths : []).slice(0, 3).map((s) => String(s).slice(0, 120)),
    suggestions: (Array.isArray(src.suggestions) ? src.suggestions : []).slice(0, 4).map((s) => String(s).slice(0, 160)),
    publishReady: Boolean(src.publishReady),
    // 与社区回答摘要的对照结论（覆盖 / 遗漏 / 增量）
    communityDiff: {
      covered: strList(src.communityDiff?.covered, 4, 80),
      missing: strList(src.communityDiff?.missing, 4, 80),
      increment: String(src.communityDiff?.increment || '').slice(0, 160)
    }
  };
}

// 跨次合并知识点分：精确名优先、互相包含兜底；分数取均值，点评取代表次的，σ 供抗噪回写
function mergeTopicScores(runs, repIdx) {
  const buckets = [];
  const findBucket = (name) =>
    buckets.find((b) => b.topic === name) ||
    buckets.find((b) => b.topic.includes(name) || name.includes(b.topic));
  runs.forEach((run, idx) => {
    for (const ts of run.topicScores) {
      const b = findBucket(ts.topic);
      if (b) {
        b.scores.push(ts.score);
        if (!b.comments.some((c) => c.idx === idx)) b.comments.push({ idx, text: ts.comment });
      } else {
        buckets.push({ topic: ts.topic, scores: [ts.score], comments: [{ idx, text: ts.comment }] });
      }
    }
  });
  return buckets.map((b) => {
    const fromRep = b.comments.find((c) => c.idx === repIdx);
    return {
      topic: b.topic,
      score: Math.round(meanOf(b.scores)),
      comment: (fromRep || b.comments[0]).text,
      sigma: round1(sampleStd(b.scores))
    };
  });
}

// 社区对照结论跨次合并：covered/missing 取并集去重（各留 4 条，代表次优先），increment 取代表次的、缺了用其他次补。
// 模型偶尔会漏输出这个字段，只取单次可能整段为空
function mergeCommunityDiff(runs, repIdx) {
  const ordered = [runs[repIdx], ...runs.filter((_, i) => i !== repIdx)];
  const union = (field) => {
    const seen = new Set();
    const out = [];
    for (const run of ordered) {
      for (const item of run.communityDiff[field]) {
        if (!item || seen.has(item)) continue;
        seen.add(item);
        out.push(item);
      }
    }
    return out.slice(0, 4);
  };
  return {
    covered: union('covered'),
    missing: union('missing'),
    increment: ordered.map((r) => r.communityDiff.increment).find(Boolean) || ''
  };
}

/* ---------------- 第二裁判（知乎直答）与判定 ---------------- */

// 直答没有 JSON mode，偶发在字符串值里夹未转义双引号。输出结构固定（score/summary/increment），
// 所以不走通用 JSON 解析而是按字段提取：score 必须命中（否则算解析失败，绝不能把缺失当成 0 分），
// 叙事字段按「字段值到下一个字段名或结尾括号」截取，值里夹了引号也不会被截断
export function parseSecondJudge(content) {
  const text = String(content);
  const score = text.match(/["']?score["']?\s*[:：]\s*(\d{1,3})(?!\d)/);
  if (!score) throw new AIError('知乎直答返回的评审结果无法解析');
  const span = (field) => {
    const m = text.match(new RegExp(`["']?${field}["']?\\s*[:：]\\s*"([\\s\\S]*?)"(?=\\s*(?:\\}|,\\s*["']?[A-Za-z_]))`));
    return m ? m[1].trim() : '';
  };
  return { score: Number(score[1]), summary: span('summary'), increment: span('increment') };
}

// 跨模型族独立复核，只在边缘判分触发。请求层失败 → 熔断 5 分钟；
// 输出解析失败不熔断（偶发的格式问题，不代表服务不可用）
async function secondOpinion(stage, question, answer, community) {
  const base = { status: 'skipped', model: '', score: null, summary: '', increment: '', note: '' };
  if (!SECOND_JUDGE_ENABLED) return base;
  if (Date.now() < secondJudgeDownUntil) return { ...base, status: 'unavailable', note: '知乎直答熔断中，稍后自动恢复' };

  let res;
  try {
    res = await zhidaChat({
      system: SECOND_JUDGE_SYSTEM,
      user: realQuizSecondJudgePrompt({ stage, question, answer, community }),
      timeoutMs: 90000
    });
  } catch (err) {
    secondJudgeDownUntil = Date.now() + SECOND_JUDGE_COOLDOWN_MS;
    console.warn(`[zhihu] 第二裁判（知乎直答）不可用，熔断 ${SECOND_JUDGE_COOLDOWN_MS / 60000} 分钟: ${err?.message}`);
    return { ...base, status: 'unavailable', note: err?.message || '知乎直答暂时不可用' };
  }
  try {
    const out = parseSecondJudge(res.content);
    return {
      status: 'ok',
      model: res.model,
      score: clampScore(out.score),
      summary: String(out.summary || '').slice(0, 300),
      increment: String(out.increment || '').slice(0, 200),
      note: ''
    };
  } catch {
    return { ...base, status: 'unavailable', model: res.model, note: '知乎直答返回的评审结果无法解析' };
  }
}

// 判定：非边缘按均分；边缘且有第二裁判 → 同侧落定（综合分按评审次数加权融合）、分歧维持边缘
function decideVerdict({ mean, edge, k, secondJudge }) {
  const pass = mean >= PASS_THRESHOLD;
  if (!edge) return { verdict: pass ? 'pass' : 'fail', finalScore: mean, kEff: k, disagree: false };
  const borderline = { verdict: 'borderline', finalScore: mean, kEff: k, disagree: false };
  if (secondJudge?.status !== 'ok') return borderline;
  const combined = Math.round((k * mean + secondJudge.score) / (k + 1));
  if ((secondJudge.score >= PASS_THRESHOLD) === pass) {
    return { verdict: pass ? 'pass' : 'fail', finalScore: combined, kEff: k + 1, disagree: false };
  }
  return { ...borderline, finalScore: combined, kEff: k + 1, disagree: true };
}

// 预审回答草稿：K=3 并行自一致性评审 → 均分 ± 95% 置信区间 + 噪声估计；
// 边缘判分请第二裁判。community 为该问题下的知乎回答摘要（可选，没有则按通用标准评）
export async function gradeRealAnswer(stage, question, answer, { community } = {}) {
  const settled = await Promise.allSettled(
    GRADE_TEMPERATURES.map((t) => gradeOnce(stage, question, answer, t, community))
  );
  const runs = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (runs.length === 0) {
    // 全部失败：原样抛出第一次失败的原因（鉴权/超时/额度等）
    throw settled[0].reason || new AIError('AI 评审失败，请稍后重试');
  }

  const k = runs.length;
  const scores = runs.map((r) => r.score);
  const mean = Math.round(meanOf(scores));
  const sigma = sampleStd(scores);
  const t = T_CRITICAL[k];
  const ci = sigma != null && t ? Math.round(t * (sigma / Math.sqrt(k)) * 10) / 10 : null;
  const cv = sigma != null ? Math.round((sigma / Math.max(mean, 1)) * 1000) / 1000 : null;

  // 代表次：总分最接近均分的一次，其叙事（summary/亮点/建议/点评）作为对外输出
  let repIdx = 0;
  for (let i = 1; i < runs.length; i += 1) {
    if (Math.abs(runs[i].score - mean) < Math.abs(runs[repIdx].score - mean)) repIdx = i;
  }
  const rep = runs[repIdx];

  // publishReady 多数投票（严格过半）
  const yesCount = runs.filter((r) => r.publishReady).length;
  const publishReady = yesCount > k / 2;

  // 边缘判定：±CI 区间跨越通过线，说明"通过与否"在评审噪声内 → 请第二裁判复核。
  // 评审本身不可信（CV>15%）时结果仅供参考、不回写掌握度，不必再花直答额度
  const reliable = cv == null ? true : cv <= 0.15;
  const edge =
    ci != null && mean - ci < PASS_THRESHOLD && mean + ci >= PASS_THRESHOLD;
  const secondJudge =
    edge && reliable
      ? await secondOpinion(stage, question, answer, community)
      : { status: 'skipped', model: '', score: null, summary: '', increment: '', note: '' };
  const verdict = decideVerdict({ mean, edge, k, secondJudge });

  // 两裁判分歧：把分差的一半计入不确定度（两位评审均值的组间方差），回写时权重自动降低
  const extra = verdict.disagree ? Math.abs(secondJudge.score - mean) / 2 : 0;
  const inflate = (s) => (extra ? round1(Math.hypot(s ?? 0, extra)) : s);
  const sigmaRounded = round1(sigma);

  return {
    overall: { score: mean, summary: rep.summary },
    topicScores: mergeTopicScores(runs, repIdx).map((ts) => ({ ...ts, sigma: inflate(ts.sigma) })),
    strengths: rep.strengths,
    suggestions: rep.suggestions,
    publishReady,
    communityDiff: mergeCommunityDiff(runs, repIdx),
    secondJudge,
    confidence: {
      k,
      runs: scores,
      mean,
      sigma: sigmaRounded,
      ci,
      cv,
      reliable,
      edge,
      threshold: PASS_THRESHOLD,
      // 判定（pass / fail / borderline）、融合第二裁判后的综合分、抗噪回写用的有效噪声与评审次数
      verdict: verdict.verdict,
      finalScore: verdict.finalScore,
      sigmaEff: inflate(sigmaRounded),
      kEff: verdict.kEff,
      disagree: verdict.disagree
    },
    gradedAt: new Date().toISOString()
  };
}
