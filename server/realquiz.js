// 以答代考：AI 提炼关键词 → 知乎「问题发现 + 搜索」并行检索真实问题 → AI 从严选题；
// v2 用学习量规评分，边缘时独立复核；发布建议和社区对照分开生成。
import { chatJSON, parseJsonLoose, AIError } from './deepseek.js';
import {
  personaSystem,
  realQuizKeywordsPrompt,
  realQuizSelectPrompt
} from './prompts.js';
import { zhihuSearch, questionRecommend, zhidaChat } from './zhihu.js';
import { ASSESSMENT_SYSTEM, assessmentPrompt } from './realquiz-prompts.js';
import { RUBRIC_VERSION, PASS_THRESHOLD, evidenceTopics, validateAssessment, summarizeAssessments, decideAssessment } from './realquiz-scoring.js';
import { ASSESSMENT_TEMPERATURE, questionPage, assessDraft, assessPublication, assessCommunityFeedback } from './realquiz-model.js';

// 从多路检索结果中归并"问题页"候选（最多 16 条供选题）。
// 搜索返回的多是回答页，统一归一到问题页 /question/<qid>：以答代考要答的是问题本身，
// 同一问题下的多条回答也随之去重；标题去掉搜索结果带的「 - 知乎」后缀
function collectCandidates(lists) {
  const seen = new Set();
  const out = [];
  for (const items of lists) {
    for (const it of items || []) {
      const url = questionPage(it.url);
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
  const byUrl = new Map(candidates.map((c) => [c.url, c]));
  const topicByName = new Map((stage.topics || []).map((t) => [String(t.name).trim(), t]));
  const picks = [];
  for (const pick of Array.isArray(sel.picks) ? sel.picks : []) {
    const url = questionPage(pick?.url);
    const source = byUrl.get(url);
    const topic = topicByName.get(String(pick?.topic || '').trim());
    if (!source?.title || !topic || picks.some((p) => p.url === url)) continue;
    picks.push({ ...source, topic: topic.name, topicId: topic.id ?? null, why: String(pick.why || '').slice(0, 80) });
    if (picks.length >= 5) break;
  }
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

const MAIN_ATTEMPTS = 3;
const SECOND_JUDGE_ENABLED = !['0', 'false', 'off'].includes(String(process.env.ZHIDA_SECOND_JUDGE ?? '').toLowerCase());
const SECOND_JUDGE_COOLDOWN_MS = 5 * 60 * 1000;
const NO_SECOND_JUDGE = Object.freeze({ status: 'skipped', model: '', score: null, summary: '', note: '' });
let secondJudgeDownUntil = 0;

async function secondOpinion(input) {
  if (!SECOND_JUDGE_ENABLED) return { ...NO_SECOND_JUDGE, note: '本服务未启用独立复核' };
  if (Date.now() < secondJudgeDownUntil) {
    return { ...NO_SECOND_JUDGE, status: 'unavailable', note: '知乎直答暂时不可用' };
  }
  let result;
  try {
    result = await zhidaChat({
      system: ASSESSMENT_SYSTEM,
      user: assessmentPrompt({ ...input, includeTopics: false }),
      timeoutMs: 45000
    });
  } catch {
    secondJudgeDownUntil = Date.now() + SECOND_JUDGE_COOLDOWN_MS;
    return { ...NO_SECOND_JUDGE, status: 'unavailable', note: '知乎直答暂时不可用' };
  }
  try {
    const graded = validateAssessment(parseJsonLoose(result.content), input.answer, input.topics, { includeTopics: false });
    if (graded) {
      return { status: 'ok', model: result.model || '', score: graded.score, summary: graded.summary, note: '' };
    }
  } catch {
    // 输出格式错误不触发服务熔断。
  }
  return { ...NO_SECOND_JUDGE, status: 'unavailable', note: '知乎直答未返回可验证的评审' };
}

export async function gradeRealAnswer(stage, question, answer, { community } = {}) {
  const topics = evidenceTopics(stage);
  const input = { stage, question, answer, topics };
  const source = Promise.resolve(community).catch(() => null);
  const attempts = await Promise.allSettled(Array.from({ length: MAIN_ATTEMPTS }, () => assessDraft(input)));
  const runs = attempts.flatMap((attempt) => attempt.status === 'fulfilled' && attempt.value ? [attempt.value] : []);
  if (!runs.length) {
    throw new AIError('本次没有获得可核对的评分。请稍后重试，草稿仍可编辑。');
  }

  const summary = summarizeAssessments(runs, topics);
  const [secondJudge, publication, feedbackResult] = await Promise.all([
    summary.eligibleForSecondJudge ? secondOpinion(input) : NO_SECOND_JUDGE,
    assessPublication(input),
    source.then((result) => assessCommunityFeedback(input, result))
  ]);
  const { verdict, resolution } = decideAssessment(summary, secondJudge);
  const { representative, topicAssessments } = summary;
  const score = Math.round(summary.meanScore * 100) / 100;
  const { community: sameQuestion, feedback } = feedbackResult;
  return {
    gradeVersion: RUBRIC_VERSION,
    overall: { score, summary: representative.summary, dimensions: summary.dimensions },
    topicAssessments,
    // 看板与复盘继续读取原有结构，仅对证据足够的知识点提供数值。
    topicScores: topicAssessments.filter((topic) => topic.stable).map(({ topic, topicId, score, comment, sigma, k }) =>
      ({ topic, topicId, score, comment, sigma, k })),
    strengths: representative.strengths,
    suggestions: representative.suggestions,
    publication,
    publishReady: publication.status === 'ready',
    community: sameQuestion,
    communityDiff: feedback,
    communityFeedbackStatus: feedback ? 'available' : sameQuestion.items.length ? 'unavailable' : 'no_reference',
    secondJudge,
    confidence: {
      k: summary.k,
      attempted: attempts.length,
      runs: summary.scores,
      mean: score,
      sigma: summary.sigma == null ? null : Math.round(summary.sigma * 10) / 10,
      ci: null,
      reliable: verdict !== 'borderline',
      edge: summary.reviewReasons.length > 0,
      reviewReasons: summary.reviewReasons,
      threshold: PASS_THRESHOLD,
      verdict,
      resolution,
      finalScore: score,
      adjudicationDifference: secondJudge.status === 'ok' ? Math.abs(secondJudge.score - score) : null,
      attempts: attempts.map((attempt) => {
        const run = attempt.status === 'fulfilled' ? attempt.value : null;
        return {
          temperature: ASSESSMENT_TEMPERATURE,
          status: run ? 'valid' : attempt.status === 'rejected' ? 'request_error' : 'invalid_output',
          ...(run ? {
            score: run.score,
            dimensions: Object.fromEntries(Object.entries(run.dimensions).map(([key, d]) => [key, d.level])),
            topics: run.topics.map((topic) => ({ key: topic.key, state: topic.state, level: topic.level }))
          } : {})
        };
      })
    },
    gradedAt: new Date().toISOString()
  };
}

