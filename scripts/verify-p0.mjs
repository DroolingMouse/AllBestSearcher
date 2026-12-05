// P0 逐项验收脚本（不替代 smoke-test，只做改造点的定向断言）
// 用法：先启动服务（npm start），再 node scripts/verify-p0.mjs
// 覆盖：P0-1 掌握度回写 / P0-2 资源结构化回填 / P0-3 邀测数据回放 / P0-4 拷库可读 / 3.0 OAuth 占位与 manual 轨
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE_URL || 'http://localhost:5065/api';
const INVITE_DB = path.join(ROOT, '.box-agent-scratch', '25e67ec5501d49b7a7b9fbcac3730488', 'uploaded.db');

const results = [];
let serverUsername = '';
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function call(pathname, { method = 'GET', body, token = '', planId = '' } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(planId ? { 'X-Plan-Id': planId } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/* ---------- P0-3 邀测数据回放（不依赖服务；逻辑与 public/js/views/map.js 的 stationProgress 一致） ---------- */
function stationProgress(planLike, sessionLike, stageId) {
  const stage = planLike.stages.find((s) => s.id === stageId);
  if (!stage) return 0;
  if (stage.status === 'reviewed') return 100;
  let cells = 0;
  if (stage.status && stage.status !== 'pending') cells += 1;
  if (String(sessionLike.notes?.[stageId]?.raw || '').trim()) cells += 1;
  if ((sessionLike.quizzes || []).some((q) => q.stageId === stageId && q.status === 'graded' && q.result)) cells += 1;
  return cells * 25;
}

function replayGrowth(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const out = {};
  for (const row of db.prepare('SELECT title, plan_json, notes_json, quizzes_json FROM plans').all()) {
    const plan = JSON.parse(row.plan_json || 'null');
    if (!plan?.stages?.length) continue;
    const sessionLike = {
      notes: JSON.parse(row.notes_json || '{}'),
      quizzes: JSON.parse(row.quizzes_json || '[]')
    };
    const sum = plan.stages.reduce((a, s) => a + stationProgress(plan, sessionLike, s.id), 0);
    out[row.title] = Math.round(sum / plan.stages.length);
  }
  db.close();
  return out;
}

function verifyP0Replay() {
  console.log('\n—— P0-3 邀测数据回放 ——');
  const growth = replayGrowth(INVITE_DB);
  console.log('   回放结果:', JSON.stringify(growth));
  const bdf = Object.entries(growth).find(([t]) => t.includes('不定积分'));
  const sc = Object.entries(growth).find(([t]) => t.includes('诗词'));
  record('P0-3 不定积分 ≈50%（4格/站）', bdf && bdf[1] >= 45 && bdf[1] <= 55, `实际 ${bdf ? bdf[1] : '缺失'}%`);
  record('P0-3 诗词创作 ≈12%', sc && sc[1] >= 10 && sc[1] <= 15, `实际 ${sc ? sc[1] : '缺失'}%`);
}

/* ---------- P0-4 拷库可读（单独拷贝 .db 主文件，不带 -wal；须在服务端写入之后跑才能验出 checkpoint 效果） ---------- */
function verifyCopyDb(expectUser) {
  console.log('\n—— P0-4 单独拷贝 .db 可读（含最新写入） ——');
  const src = path.join(ROOT, 'data', 'zhidao.db');
  const tmp = path.join(ROOT, 'data', `copy-check-${Date.now()}.db`);
  fs.copyFileSync(src, tmp); // 故意不带 -wal / -shm
  try {
    const db = new DatabaseSync(tmp, { readOnly: true });
    const plans = db.prepare('SELECT COUNT(*) AS n FROM plans').get().n;
    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const fp = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='user_fingerprint'").get().n;
    const freshUser = expectUser ? db.prepare('SELECT id FROM users WHERE username = ?').get(expectUser) : null;
    db.close();
    record('P0-4 拷贝库含完整数据', plans > 0 && users > 0, `plans=${plans} users=${users}`);
    record('P0-4 user_fingerprint 表已建且随主库可拷', fp === 1);
    record(
      'P0-4 checkpoint 已合入本次运行的最新写入',
      Boolean(freshUser),
      freshUser ? `本次账号 ${expectUser} 已在主库` : `最新账号 ${expectUser} 不在主库（仍滞留 WAL）`
    );
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  const wal = `${src}-wal`;
  const walSize = fs.existsSync(wal) ? fs.statSync(wal).size : 0;
  console.log(`   当前 wal 体积: ${(walSize / 1024).toFixed(0)}KB（TRUNCATE checkpoint 后应接近 0）`);
}

/* ---------- 服务端用例：3.0 占位 / manual 轨 / P0-1 / P0-2 ---------- */
async function verifyServerFlow() {
  console.log('\n—— 3.0 OAuth 占位（未配置 → not_configured，HTTP 200）——');
  serverUsername = `p0_${Math.floor(Math.random() * 1e6)}`;
  const username = serverUsername;
  const reg = await call('/auth/register', { method: 'POST', body: { username, password: 'test123456' } });
  const token = reg.data.token;
  if (!token) throw new Error(`注册失败: ${JSON.stringify(reg.data)}`);
  const H = { token };

  const authorize = await call('/zhihu/oauth/authorize', { token: H.token });
  record('3.0 authorize 未配置返回 not_configured', authorize.status === 200 && authorize.data.status === 'not_configured', JSON.stringify(authorize.data));
  const callback = await call('/zhihu/oauth/callback?code=abc&state=xyz');
  record('3.0 callback 未配置返回 not_configured', callback.status === 200 && callback.data.status === 'not_configured');
  const disconnect = await call('/zhihu/oauth/disconnect', { method: 'POST', body: {}, token: H.token });
  record('3.0 disconnect 未配置返回 not_configured', disconnect.status === 200 && disconnect.data.status === 'not_configured');
  const mefp = await call('/me/fingerprint', { token: H.token });
  record('3.0 新账号无指纹（fingerprint=null）且 oauth.configured=false', mefp.status === 200 && mefp.data.fingerprint === null && mefp.data.oauth?.configured === false);

  console.log('\n—— 3.0 manual 轨（本阶段主力数据源）——');
  const saved = await call('/me/fingerprint', {
    method: 'POST',
    token: H.token,
    body: { domains: ['微积分', '摄影后期'], levelDesc: '微积分大学学过一点，摄影完全新手', style: '图解速览', favoriteTitles: ['有哪些值得反复观看的纪录片？', '零基础学板绘应该从什么练起？'] }
  });
  const fp = saved.data.fingerprint;
  record(
    'manual 轨产出 fingerprint（source=manual）',
    saved.status === 200 && fp?.source === 'manual' && Array.isArray(fp.domains) && fp.domains.length > 0,
    fp ? `domains=${fp.domains.map((d) => d.name).join('/')} style=${fp.style || '-'}` : JSON.stringify(saved.data)
  );
  const state1 = await call('/state', { token: H.token });
  record(
    '/state 暴露指纹与地貌映射（P1-3 消费口）',
    state1.data.fingerprint?.source === 'manual' && Array.isArray(state1.data.fingerprintTerrain?.fog) && state1.data.fingerprintTerrain.fog.length > 0,
    `terrain=${JSON.stringify(state1.data.fingerprintTerrain)}`
  );

  console.log('\n—— P0-2 + P1-4 + P0-1：新建计划全链路 ——');
  const budget = 2 * 2 * 7; // dailyHours=2 × totalWeeks=2 × 7 = 28h
  const created = await call('/plans', {
    method: 'POST',
    token: H.token,
    body: { goal: '两周入门 Python 自动化办公，能写脚本批量处理 Excel', levelDesc: '会 Excel，没写过代码', dailyHours: 2, totalWeeks: 2 }
  });
  const planId = created.data.session?.id;
  if (!planId) throw new Error(`创建计划失败: ${JSON.stringify(created.data)}`);
  // 快速走完诊断（走 /diagnosis/finish，少花轮次）
  await call('/diagnosis/message/stream', { method: 'POST', token: H.token, planId, body: { text: '平时只用 Excel 函数，完全没写过代码，想自动化处理报表' } });
  const fin = await call('/diagnosis/finish', { method: 'POST', token: H.token, planId });
  if (!fin.data.diagnosis) throw new Error('强制诊断失败');
  console.log(`   诊断完成: ${fin.data.diagnosis.level}`);

  const gen = await call('/plan/generate', { method: 'POST', token: H.token, planId });
  const plan = gen.data.plan;
  if (!plan?.stages?.length) throw new Error(`规划失败: ${JSON.stringify(gen.data)}`);
  const totalHours = plan.stages.reduce((a, s) => a + s.topics.reduce((x, t) => x + t.hours, 0), 0);
  const cap = Math.floor(budget * 1.1);
  record('P1-4 总学时 ≤ 预算 110%', totalHours <= cap, `总学时 ${totalHours}h / 预算 ${budget}h（110% 整数上限 ${cap}h）`);

  // 等待异步资源回填（enrichPlanResources + 默认路线，最长 90 秒）
  console.log('   等待知乎资源回填与默认路线…');
  let enriched = null;
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 3000));
    const st = await call('/state', { token: H.token, planId });
    enriched = st.data.session?.plan;
    const anyBackfilled = enriched?.stages?.some(
      (s) => Array.isArray(s.resources) && s.resources.some((r) => typeof r === 'object' && /^https?:\/\/(?:www\.)?zhihu\.com\//.test(String(r.url || '')))
    );
    if (anyBackfilled && enriched?.route?.stations?.length) break;
  }
  const withUrl = (enriched?.stages || []).filter(
    (s) => Array.isArray(s.resources) && s.resources.some((r) => typeof r === 'object' && /^https?:\/\/(?:www\.)?zhihu\.com\//.test(String(r.url || '')))
  );
  record('P0-2 至少一个 stage 的 resources 含 zhihu.com 结构化链接', withUrl.length > 0, `回填阶段数 ${withUrl.length}/${enriched?.stages?.length || 0}`);
  const fakeRes = (enriched?.stages || []).some((s) => (Array.isArray(s.resources) ? s.resources : []).some((r) => typeof r === 'string' && /(知乎.*(高赞|回答|文章|话题))/.test(r)));
  record('P0-2 无模型编造的「知乎XX高赞回答」伪资源名', !fakeRes, fakeRes ? '仍存在伪资源名！' : '干净');
  const autoRoute = enriched?.route?.stations?.length > 0;
  record('P1-5 路径生成后自动串默认路线', autoRoute, enriched?.route ? `${enriched.route.province} ${enriched.route.stations.length} 站` : '无路线');

  // P0-1：出题式测验 → topicScores 覆盖全部知识点 + 掌握度真实回写
  const s1 = enriched.stages[0];
  const quiz = await call('/quiz/start', { method: 'POST', token: H.token, planId, body: { stageId: s1.id, mode: 'questions', config: { choice: 2, short: 1 }, strictness: '适中' } });
  const questions = quiz.data.quiz?.questions;
  if (!questions?.length) throw new Error('出题失败');
  const answers = questions.map((q) => ({
    qid: q.id,
    answer: q.type === 'choice' ? q.options[0] : '自动化办公就是把重复操作交给脚本：读取文件、逐行处理、写出结果。我会先跑通官方示例，再改成自己的数据源，比如用循环批量重命名工作表并另存新文件。'
  }));
  const graded = await call('/quiz/submit', { method: 'POST', token: H.token, planId, body: { stageId: s1.id, answers } });
  const result = graded.data.quiz?.result;
  record(
    'P0-1 topicScores 覆盖本阶段全部知识点',
    Array.isArray(result?.topicScores) && result.topicScores.length === s1.topics.length,
    `topicScores=${result?.topicScores?.length || 0} / topics=${s1.topics.length}`
  );
  const upd = result?.masteryUpdate;
  record(
    'P0-1 掌握度真实回写（applied=true 且至少一个 after>0）',
    upd?.applied === true && upd.topics.some((t) => t.after > 0),
    upd ? `applied=${upd.applied} reason=${upd.reason || '-'} 回写 ${upd.topics.length} 条` : '无 masteryUpdate'
  );
  const freshState = await call('/state', { token: H.token, planId });
  const freshS1 = freshState.data.session.plan.stages.find((s) => s.id === s1.id);
  record('P0-1 热力图有数据（stage.topics 里至少一个 mastery>0）', freshS1.topics.some((t) => t.mastery > 0), freshS1.topics.map((t) => `${t.name}:${t.mastery}%`).join(' '));

  console.log('\n—— 无指纹闭环（source=none 回归）——');
  const u2 = `p0n_${Math.floor(Math.random() * 1e6)}`;
  const reg2 = await call('/auth/register', { method: 'POST', body: { username: u2, password: 'test123456' } });
  const t2 = reg2.data.token;
  const created2 = await call('/plans', { method: 'POST', token: t2, body: { goal: '四周学会游泳自由泳', dailyHours: 1, totalWeeks: 3 } });
  const planId2 = created2.data.session.id;
  await call('/diagnosis/message/stream', { method: 'POST', token: t2, planId: planId2, body: { text: '会一点蛙泳，自由泳换气总呛水' } });
  const fin2 = await call('/diagnosis/finish', { method: 'POST', token: t2, planId: planId2 });
  const gen2 = await call('/plan/generate', { method: 'POST', token: t2, planId: planId2 });
  const st2 = await call('/state', { token: t2, planId: planId2 });
  record(
    '无指纹账号全程无感（fingerprint=null 且规划正常）',
    fin2.status === 200 && gen2.data.plan?.stages?.length > 0 && st2.data.fingerprint === null,
    `stages=${gen2.data.plan?.stages?.length || 0}`
  );
}

function main() {
  verifyP0Replay();
  verifyServerFlow()
    .catch((err) => {
      record('verify-p0 流程异常', false, err?.message || String(err));
    })
    .finally(() => {
      // 拷库断言放最后：验证本次运行写入的最新数据已通过 checkpoint 合入主库
      verifyCopyDb(serverUsername);
      const failed = results.filter((r) => !r.ok);
      console.log(`\n—— verify-p0 完成：${results.length - failed.length}/${results.length} 通过 ——`);
      process.exit(failed.length ? 1 : 0);
    });
}

main();
