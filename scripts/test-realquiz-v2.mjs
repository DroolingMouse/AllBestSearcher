import assert from 'node:assert/strict';
import test from 'node:test';
import { assessmentPrompt, publicationPrompt, communityFeedbackPrompt } from '../server/realquiz-prompts.js';
import {
  DIMENSIONS, decideAssessment, evidenceTopics, summarizeAssessments,
  validateAssessment, validatePublication
} from '../server/realquiz-scoring.js';
import { filterCommunity } from '../server/realquiz-model.js';

const answer = '按业务主键去重，并核对结果。第二段补充边界条件。';
const question = { title: '如何去重？', url: 'https://www.zhihu.com/question/123' };
const stage = { name: '数据清理', topics: [
  { id: 'topic1', name: '主键' },
  { id: 'topic2', name: '日期' }
] };
const topics = evidenceTopics(stage);
const evidence = '按业务主键去重';

function response(levels = [3, 3, 3, 3]) {
  return {
    dimensions: Object.fromEntries(Object.keys(DIMENSIONS).map((key, i) => [
      key, { level: levels[i], evidence, reason: '草稿有直接说明' }
    ])),
    topics: [
      { key: 'T1', state: 'observed', level: 3, evidence, reason: '说明了去重用键' },
      { key: 'T2', state: 'not_assessed', level: null, evidence: null, reason: '题目不涉及日期' }
    ],
    summary: '说清楚了关键做法。'
  };
}

test('四维服务端计算，拒绝字符串等级、缺少维度或伪证据', () => {
  const raw = response([3, 2, 4, 2]);
  assert.equal(validateAssessment(raw, answer, topics).score, 70);
  raw.dimensions.relevance.level = '2';
  assert.equal(validateAssessment(raw, answer, topics), null);
  raw.dimensions.relevance.level = 2;
  raw.dimensions.relevance.evidence = '并不存在于草稿';
  assert.equal(validateAssessment(raw, answer, topics), null);
  delete raw.dimensions.coverage;
  assert.equal(validateAssessment(raw, answer, topics), null);
});

test('实际零分有效，缺失和重复的知识点不会变成零分', () => {
  const raw = response([0, 0, 0, 0]);
  raw.topics.push({ ...raw.topics[0] });
  const scored = validateAssessment(raw, answer, topics);
  assert.equal(scored.score, 0);
  assert.equal(scored.topics[0].state, 'invalid');
  assert.equal(scored.topics[0].level, null);
  const summary = summarizeAssessments([scored, scored, scored], topics);
  assert.ok(summary.reviewReasons.includes('insufficient_scope'));
  assert.equal(summary.topicAssessments[0].stable, false);
});

test('同分临界照样复核，异侧或大分差时保留待复盘', () => {
  const scored = validateAssessment(response([2, 3, 2, 4]), answer, topics);
  assert.equal(scored.score, 62.5);
  const summary = summarizeAssessments([scored, scored, scored], topics);
  assert.equal(summary.sigma, 0);
  assert.deepEqual(summary.reviewReasons, ['near_threshold']);
  assert.equal(decideAssessment(summary, { status: 'ok', score: 65 }).resolution, 'confirmed');
  assert.equal(decideAssessment(summary, { status: 'ok', score: 57.5 }).verdict, 'borderline');
  assert.equal(decideAssessment(summary, { status: 'ok', score: 90 }).resolution, 'disagreement');
  assert.equal(decideAssessment(summary, { status: 'unavailable' }).verdict, 'borderline');
});

test('单次评审不会确认过线或提供可回写的知识点分', () => {
  const score = validateAssessment(response(), answer, topics);
  const summary = summarizeAssessments([score], topics);
  assert.deepEqual(summary.reviewReasons, ['low_sample']);
  assert.equal(decideAssessment(summary, { status: 'ok', score: 75 }).verdict, 'borderline');
  assert.equal(summary.topicAssessments[0].score, null);
});

test('知识点证据口径独立，稳定的真实零分保留，未考察为空', () => {
  const raw = response();
  raw.topics[0].level = 0;
  const score = validateAssessment(raw, answer, topics);
  const summary = summarizeAssessments([score, score], topics);
  assert.equal(summary.topicAssessments[0].score, 0);
  assert.equal(summary.topicAssessments[0].sigma, 10);
  assert.equal(summary.topicAssessments[0].stable, true);
  assert.equal(summary.topicAssessments[1].state, 'not_assessed');
  assert.equal(summary.topicAssessments[1].score, null);
  const legacy = evidenceTopics({ topics: [{ name: '旧计划' }, { id: 'same' }, { id: 'same' }] });
  assert.deepEqual(legacy.map((t) => t.id), [null, null, null]);
});

test('仅同题摘要进入反馈，学习评审和发布提示词与社区内容隔离', () => {
  const community = filterCommunity(question, { status: 'ok', items: [
    { url: `${question.url}/answer/456`, summary: '仅属于社区反馈的标记' },
    { url: 'https://www.zhihu.com/question/124/answer/456', summary: '另一个问题的摘要' },
    { url: 'https://other.example/zhihu.com/question/123', summary: '域名不匹配' }
  ] });
  assert.equal(community.items.length, 1);
  const input = { stage, topics, question, answer, community };
  assert.doesNotMatch(assessmentPrompt(input), /仅属于社区反馈的标记/);
  assert.doesNotMatch(publicationPrompt(input), /仅属于社区反馈的标记/);
  assert.match(communityFeedbackPrompt(input), /仅属于社区反馈的标记/);
  assert.equal(validatePublication({ status: true, reason: '字段错误' }).status, 'unavailable');
});
