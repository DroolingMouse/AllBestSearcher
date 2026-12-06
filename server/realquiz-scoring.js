// 以答代考 v2：量规、结构验证和聚合。输入证据只能来自提交的草稿。
export const RUBRIC_VERSION = 'realquiz-v2.0';
export const PASS_THRESHOLD = 60;
export const BOUNDARY_MARGIN = 4;
export const MAX_SCORE_SD = 12;
export const MIN_TOPIC_SIGMA = 10;
export const MAX_TOPIC_SPREAD = 25;

export const DIMENSIONS = Object.freeze({
  correctness: 40,
  coverage: 30,
  reasoning: 20,
  relevance: 10
});

export function evidenceTopics(stage) {
  const counts = new Map();
  for (const t of stage.topics || []) {
    if (typeof t.id === 'string' && t.id) counts.set(t.id, (counts.get(t.id) || 0) + 1);
  }
  return (stage.topics || []).map((t, index) => ({
    key: `T${index + 1}`,
    id: counts.get(t.id) === 1 ? t.id : null,
    name: String(t.name || ''),
    scope: String(t.why || '').slice(0, 180)
  }));
}

function level(value) {
  return Number.isInteger(value) && value >= 0 && value <= 4;
}

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function quote(value, answer) {
  const fragment = typeof value === 'string' ? value.trim() : '';
  if (fragment.length > 180 || fragment.replace(/\s/g, '').length < 4) return null;
  if (answer.includes(fragment)) return fragment;
  // 忽略模型摘录与草稿之间的换行或缩进差异，返回的证据仍取草稿原文。
  const tokens = fragment.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return answer.match(new RegExp(tokens.join('\\s+'), 'u'))?.[0] || null;
}

function list(value, limit, size) {
  return Array.isArray(value) ? value.map((item) => text(item, size)).filter(Boolean).slice(0, limit) : [];
}

export function validateAssessment(raw, answer, topics, { includeTopics = true } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const names = Object.keys(DIMENSIONS);
  if (Object.keys(raw.dimensions || {}).length !== names.length) return null;
  const dimensions = {};
  let score = 0;
  for (const name of names) {
    const row = raw.dimensions[name];
    if (!level(row?.level) || !text(row.reason, 120)) return null;
    const evidence = quote(row.evidence, answer);
    if (!evidence && (row.level > 0 || row.evidence !== null)) return null;
    dimensions[name] = { level: row.level, evidence, reason: text(row.reason, 120) };
    score += DIMENSIONS[name] * row.level / 4;
  }
  const assessed = [];
  if (includeTopics) {
    const byKey = new Map();
    for (const row of Array.isArray(raw.topics) ? raw.topics : []) {
      byKey.set(row?.key, byKey.has(row?.key) ? null : row);
    }
    for (const topic of topics) {
      const row = byKey.get(topic.key);
      const reason = text(row?.reason, 120);
      const evidence = quote(row?.evidence, answer);
      const observed = row?.state === 'observed' && level(row.level) && evidence;
      const unscored = ['missing', 'not_assessed'].includes(row?.state) && row.level === null && row.evidence === null;
      const state = reason && (observed || unscored) ? row.state : 'invalid';
      assessed.push({
        ...topic, state, level: state === 'observed' ? row.level : null,
        evidence: state === 'observed' ? evidence : null, reason: state === 'invalid' ? '' : reason
      });
    }
  }
  const summary = text(raw.summary, 400);
  if (!summary) return null;
  return { score, dimensions, topics: assessed, summary, strengths: list(raw.strengths, 3, 120), suggestions: list(raw.suggestions, 4, 160) };
}

export function validatePublication(raw) {
  const reason = text(raw?.reason, 240);
  if (!['ready', 'revise'].includes(raw?.status) || !reason) return { status: 'unavailable', reason: '' };
  return { status: raw.status, reason };
}

export function validateCommunityFeedback(raw) {
  const diff = {
    covered: list(raw?.covered, 4, 120),
    missing: list(raw?.missing, 4, 120),
    increment: text(raw?.increment, 180)
  };
  return diff.covered.length || diff.missing.length || diff.increment ? diff : null;
}

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const round1 = (n) => Math.round(n * 10) / 10;

function sampleSd(values) {
  if (values.length < 2) return null;
  const average = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - average) ** 2, 0) / (values.length - 1));
}

export function summarizeAssessments(runs, topics) {
  const scores = runs.map((run) => run.score);
  const meanScore = mean(scores);
  const sigma = sampleSd(scores);
  const representative = runs.reduce((closest, run) =>
    Math.abs(run.score - meanScore) < Math.abs(closest.score - meanScore) ? run : closest);
  const majority = Math.floor(runs.length / 2) + 1;
  const topicAssessments = topics.map((topic, index) => {
    const rows = runs.map((run) => run.topics[index]);
    const observed = rows.filter((row) => row.state === 'observed');
    const missing = rows.filter((row) => row.state === 'missing');
    const votes = observed.map((row) => row.level * 25);
    const assessed = observed.length + missing.length;
    const supported = observed.length >= Math.max(2, majority);
    const state = supported ? 'observed'
      : missing.length >= majority ? 'missing'
      : rows.every((row) => row.state === 'not_assessed') ? 'not_assessed' : 'insufficient';
    const example = state === 'observed'
      ? observed.reduce((closest, row) => Math.abs(row.level * 25 - mean(votes)) < Math.abs(closest.level * 25 - mean(votes)) ? row : closest)
      : rows.find((row) => row.state === state);
    const stable = supported && Math.max(...votes) - Math.min(...votes) <= MAX_TOPIC_SPREAD;
    return {
      topicKey: topic.key, topicId: topic.id, topic: topic.name, state, stable,
      score: supported ? round1(mean(votes)) : null,
      comment: example?.reason || '',
      evidence: example?.evidence || null,
      k: observed.length, assessed,
      sigma: supported ? round1(Math.max(MIN_TOPIC_SIGMA, sampleSd(votes))) : null
    };
  });

  const k = scores.length;
  const highNoise = sigma != null && sigma > MAX_SCORE_SD;
  const insufficientScope = !topicAssessments.some((topic) => topic.assessed >= majority);
  const primaryPass = meanScore >= PASS_THRESHOLD;
  const reviewReasons = [];
  if (k < 2) reviewReasons.push('low_sample');
  if (highNoise) reviewReasons.push('high_dispersion');
  if (insufficientScope) reviewReasons.push('insufficient_scope');
  if (Math.abs(meanScore - PASS_THRESHOLD) <= BOUNDARY_MARGIN) reviewReasons.push('near_threshold');
  if (scores.some((score) => (score >= PASS_THRESHOLD) !== primaryPass)) reviewReasons.push('split_votes');
  const eligibleForSecondJudge = k >= 2 && !highNoise && !insufficientScope && reviewReasons.length > 0;
  const dimensions = Object.entries(DIMENSIONS).map(([key, weight]) => ({
    key, weight, score: round1(mean(runs.map((run) => run.dimensions[key].level)) * 25),
    evidence: representative.dimensions[key].evidence,
    reason: representative.dimensions[key].reason
  }));
  return { meanScore, sigma, scores, k, primaryPass, reviewReasons, eligibleForSecondJudge, representative, dimensions, topicAssessments };
}

export function decideAssessment(summary, secondJudge) {
  const primary = summary.primaryPass ? 'pass' : 'fail';
  if (!summary.reviewReasons.length) return { verdict: primary, resolution: 'primary' };
  if (!summary.eligibleForSecondJudge || secondJudge.status !== 'ok') {
    return { verdict: 'borderline', resolution: 'pending' };
  }
  if ((secondJudge.score >= PASS_THRESHOLD) !== summary.primaryPass ||
      Math.abs(secondJudge.score - summary.meanScore) > MAX_SCORE_SD) {
    return { verdict: 'borderline', resolution: 'disagreement' };
  }
  return { verdict: primary, resolution: 'confirmed' };
}
