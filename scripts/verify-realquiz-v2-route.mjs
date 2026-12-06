// 独立 SQLite 与本地模拟模型，验证正式路由和落库。无需外部密钥。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const answer = '先按业务主键识别重复数据，再采用排序保留最后一条记录的规则，核对去重前后的数量和结果。';
const evidence = '按业务主键识别重复数据';
const question = { title: '如何判断哪些数据是重复的？', url: 'https://www.zhihu.com/question/123' };
let modelCalls = 0;
let broken = false;
let notify;
let release;
const mainStarted = new Promise((resolve) => { notify = resolve; });
const canGrade = new Promise((resolve) => { release = resolve; });
const model = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { messages } = JSON.parse(body);
  const user = messages[1].content;
  modelCalls += 1;
  let result;
  if (user.includes('四项维度') || user.includes('行为等级')) {
    notify();
    await canGrade;
    const input = JSON.parse(user.slice(user.lastIndexOf('【输入 JSON】\n') + '【输入 JSON】\n'.length));
    assert.equal(input.answer, answer);
    assert.equal('references' in input, false);
    result = broken ? { score: 99 } : {
      dimensions: Object.fromEntries(['correctness', 'coverage', 'reasoning', 'relevance'].map((key) => [
        key, { level: 3, evidence, reason: '写出了具体规则' }
      ])),
      topics: input.topics.map(({ key }, i) => i === 0
        ? { key, state: 'observed', level: 3, evidence, reason: '有清楚做法' }
        : { key, state: 'not_assessed', level: null, evidence: null, reason: '不在本题范围' }),
      summary: '说明了关键步骤'
    };
  } else {
    result = { status: 'revise', reason: '可增加一个示例' };
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
}).listen(0, '127.0.0.1');
await once(model, 'listening');
process.env.DEEPSEEK_API_KEY = 'local-fixture';
process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${model.address().port}`;
process.env.ZHIHU_ACCESS_SECRET = '';
process.env.ZHIDA_SECOND_JUDGE = 'off';
process.env.ZHIDAO_DATA_DIR = fs.mkdtempSync(path.join(process.env.REALQUIZ_TEST_WORKDIR || os.tmpdir(), 'satori-realquiz-'));

const { default: router } = await import('../server/routes.js');
const { getPlanRow, sessionFromRow, savePlan } = await import('../server/store.js');
const app = express().use(express.json()).use('/api', router);
const web = app.listen(0, '127.0.0.1');
await once(web, 'listening');
const base = `http://127.0.0.1:${web.address().port}/api`;

try {
  const guest = await fetch(`${base}/auth/guest`, { method: 'POST' });
  assert.equal(guest.ok, true);
  const { token } = await guest.json();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const state = await (await fetch(`${base}/state`, { headers })).json();
  const { user, session } = state;
  const stage = session.plan.stages[0];
  const stageId = stage.id;
  const load = () => sessionFromRow(getPlanRow(user.id, session.id));
  const payload = (quizId) => ({ stageId, quizId, answer });
  const send = (route, body) => fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
  const draft = (id) => ({ id, stageId, mode: 'real', status: 'active', question, startedAt: new Date().toISOString(), answer: '' });
  session.quizzes.push(draft('fixture-v2'));
  savePlan(session);
  const pending = send('/quiz/real/grade', payload('fixture-v2'));
  await mainStarted;
  const duplicate = await send('/quiz/real/grade', payload('fixture-v2'));
  assert.equal(duplicate.status, 409);
  const note = '并行保存的笔记须保留';
  assert.equal((await send('/notes/save', { stageId, raw: note })).ok, true);
  release();
  const graded = await pending;
  assert.equal(graded.status, 200);
  const { quiz } = await graded.json();
  assert.equal(quiz.result.gradeVersion, 'realquiz-v2.0');
  assert.equal(quiz.result.overall.score, 75);
  assert.equal(quiz.result.confidence.verdict, 'pass');
  assert.equal(quiz.result.publication.status, 'revise');
  assert.equal(quiz.result.masteryUpdate.topics.length, 1);
  assert.equal(quiz.result.masteryUpdate.topics[0].topicId, stage.topics[0].id);
  assert.equal(load().notes[stageId].raw, note);
  const calls = modelCalls;
  const retry = await send('/quiz/real/grade', payload('fixture-v2'));
  assert.equal(retry.ok, true);
  assert.equal(modelCalls, calls);
  assert.equal((await retry.json()).quiz.result.masteryUpdate.topics[0].after,
    quiz.result.masteryUpdate.topics[0].after);

  broken = true;
  const next = load();
  next.quizzes.push(draft('fixture-invalid'));
  savePlan(next);
  const invalid = await send('/quiz/real/grade', payload('fixture-invalid'));
  assert.equal(invalid.ok, false);
  const afterFailure = load().quizzes.find((q) => q.id === 'fixture-invalid');
  assert.equal(afterFailure.status, 'active');
  assert.equal(afterFailure.result ?? null, null);
  console.log('通过：真实路由、独立发布建议、严格 ID 回写、并行笔记保留、重复提交、全无效评分。');
} finally {
  release();
  web.close();
  model.close();
}
