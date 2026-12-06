// 在相同草稿与题面上重复评分。社区臂调用独立反馈模块，摘要从已归档的同题 fixture 读取。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DRAFT_GROUPS } from './validity-drafts.mjs';
import { RUBRIC_VERSION, evidenceTopics } from '../server/realquiz-scoring.js';
import { ASSESSMENT_TEMPERATURE, assessDraft, assessCommunityFeedback, filterCommunity } from '../server/realquiz-model.js';

const resultsPath = process.env.REALQUIZ_CALIBRATION_OUTPUT ||
  fileURLToPath(new URL('../docs/以答代考v2-评分复测原始数据.jsonl', import.meta.url));
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/community-fixtures.json', import.meta.url), 'utf8')).drafts;
const arms = ['no_community', 'with_community'];
const concurrency = Math.min(20, Math.max(1, Number(process.env.REALQUIZ_CALIBRATION_CONCURRENCY) || 10));
const tasks = [];
const meta = {
  version: RUBRIC_VERSION, type: 'design', repeats: 5, samples: 30, arms,
  model: process.env.DEEPSEEK_MODEL || 'deepseek-chat', temperature: ASSESSMENT_TEMPERATURE,
  questionSource: 'community-fixtures.json, matchedTitle and questionUrl shared by both arms',
  drafts: []
};

for (const group of DRAFT_GROUPS) {
  const fixture = fixtures[`${group.id}m`];
  const question = { title: fixture.matchedTitle, url: fixture.questionUrl };
  const reference = filterCommunity(question, fixture.community);
  if (!reference.items.length) throw new Error(`实验组没有可用同题摘要：${group.id}`);
  meta.drafts.push({
    group: group.id, originalTitle: group.question.title, questionTitle: question.title,
    matchDice: fixture.matchDice, referenceCount: reference.items.length
  });
  for (const [tier, answer] of Object.entries(group.drafts)) {
    const input = { stage: group.stage, topics: evidenceTopics(group.stage), question, answer };
    for (let repeat = 1; repeat <= 5; repeat += 1) {
      for (const arm of arms) tasks.push({ group: group.id, tier, input, repeat, arm, reference });
    }
  }
}

// 固定种子打散组别与批次，避免把一组集中在不同时间段。
let seed = 30198;
for (let i = tasks.length - 1; i > 0; i -= 1) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const j = seed % (i + 1);
  [tasks[i], tasks[j]] = [tasks[j], tasks[i]];
}

const key = ({ group, tier, repeat, arm }) => `${group}/${tier}/${repeat}/${arm}`;
const rows = fs.existsSync(resultsPath)
  ? fs.readFileSync(resultsPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  : [];
if (rows.length && JSON.stringify(rows[0]) !== JSON.stringify(meta)) {
  throw new Error('断点文件的模型、量规或实验设计发生变更');
}
if (!rows.length) fs.appendFileSync(resultsPath, JSON.stringify(meta) + '\n');
const retry = process.argv.includes('--retry-invalid');
const saved = new Map(rows.slice(1).map((row) => [key(row), row]));
const queue = tasks.filter((task) => retry
  ? saved.has(key(task)) && saved.get(key(task)).status !== 'valid' && !saved.get(key(task)).recovery
  : !saved.has(key(task)));
let offset = 0;
let completed = 0;
let failures = 0;

async function run(task) {
  const { group, tier, repeat, arm, input, reference } = task;
  const started = Date.now();
  let scored;
  let status;
  try {
    scored = await assessDraft(input);
    status = scored ? 'valid' : 'invalid_output';
  } catch (err) {
    const http = /\(HTTP (\d{3})\)/.exec(err?.message || '');
    status = http ? `http_${http[1]}` : 'request_error';
  }
  let feedback = null;
  if (arm === 'with_community' && status === 'valid') {
    ({ feedback } = await assessCommunityFeedback(input, reference));
  }
  const row = {
    type: 'run', group, tier, repeat, arm, status, elapsedMs: Date.now() - started,
    ...(retry ? { recovery: 'evidence_validation_v2' } : {}),
    score: scored?.score ?? null,
    dimensions: scored ? Object.fromEntries(Object.entries(scored.dimensions).map(([id, d]) => [id, d.level])) : null,
    topics: scored?.topics.map(({ key, state, level }) => ({ key, state, level })) || [],
    feedback: arm === 'with_community' ? Boolean(feedback) : null
  };
  fs.appendFileSync(resultsPath, JSON.stringify(row) + '\n');
  if (status !== 'valid') failures += 1;
  completed += 1;
  if (completed % 10 === 0 || (completed <= 12 && status !== 'valid') || completed === queue.length) {
    console.log(`${completed}/${queue.length} 完成，${failures} 条主评分未通过结构校验或请求失败；最近状态 ${status}`);
  }
}

async function worker() {
  while (offset < queue.length) {
    const task = queue[offset++];
    await run(task);
    if (completed >= 12 && failures === completed) throw new Error('前 12 条主评分全部不可用，停止消耗请求');
  }
}

console.log(`实验 ${tasks.length} 轮，${retry ? '失败单元补测' : '首次评审'} ${queue.length} 轮，并发 ${concurrency}`);
await Promise.all(Array.from({ length: concurrency }, worker));
