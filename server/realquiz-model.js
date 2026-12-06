import { chatJSON } from './deepseek.js';
import { ASSESSMENT_SYSTEM, EDITORIAL_SYSTEM, assessmentPrompt, publicationPrompt, communityFeedbackPrompt } from './realquiz-prompts.js';
import { validateAssessment, validatePublication, validateCommunityFeedback } from './realquiz-scoring.js';
import { canonicalQuestionUrl } from './zhihu.js';

export const ASSESSMENT_TEMPERATURE = 0.1;

export function questionPage(url) {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) ||
        !['zhihu.com', 'www.zhihu.com'].includes(parsed.hostname) ||
        !/^\/question\/\d+(?:\/answer\/\d+)?\/?$/.test(parsed.pathname)) return '';
    return canonicalQuestionUrl(parsed.href);
  } catch {
    return '';
  }
}

export function filterCommunity(question, community) {
  const page = questionPage(question.url);
  const incoming = Array.isArray(community?.items) ? community.items : [];
  const items = incoming.filter((item) => page && questionPage(item?.url) === page &&
    typeof item.summary === 'string' && item.summary.trim()).slice(0, 10);
  const status = incoming.length && !items.length ? 'mismatch' : community?.status || 'unavailable';
  return {
    status, items, total: items.length ? Math.max(items.length, Number(community?.total) || 0) : 0,
    cachedAt: community?.cachedAt ?? null
  };
}

export async function assessDraft(input) {
  const raw = await chatJSON({
    system: ASSESSMENT_SYSTEM, user: assessmentPrompt(input),
    temperature: ASSESSMENT_TEMPERATURE, timeoutMs: 60000, maxAttempts: 1, maxTokens: 6000
  });
  return validateAssessment(raw, input.answer, input.topics);
}

async function editorial(prompt) {
  try {
    return await chatJSON({
      system: EDITORIAL_SYSTEM, user: prompt, temperature: 0.1,
      timeoutMs: 30000, maxAttempts: 1, maxTokens: 650
    });
  } catch {
    return null;
  }
}

export async function assessPublication(input) {
  return validatePublication(await editorial(publicationPrompt(input)));
}

export async function assessCommunityFeedback(input, source) {
  const community = filterCommunity(input.question, source);
  const feedback = community.items.length
    ? validateCommunityFeedback(await editorial(communityFeedbackPrompt({ ...input, community })))
    : null;
  return { community, feedback };
}
