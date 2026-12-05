// 生成「含知识指纹等完整数据」的演示账号：指纹 → 计划（诊断开场白注入指纹）→ 笔记 → 测验 → 掌握度/生长数据
// 用法：服务运行中执行 node scripts/seed-fingerprint-demo.mjs
//   账号/密码可用环境变量覆盖：SEED_FP_USER / SEED_FP_PASS
const BASE = process.env.BASE_URL || 'http://localhost:5065/api';
const USERNAME = process.env.SEED_FP_USER || 'fp_demo';
const PASSWORD = process.env.SEED_FP_PASS || 'fpdemo123';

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
  if (!res.ok) throw new Error(`${pathname} 失败: ${data.error || res.status}`);
  return data;
}

// 诊断流式聊天：只关心是否结束（正文逐字推送这里不需要）
async function diagnose(token, planId, text) {
  const res = await fetch(`${BASE}/diagnosis/message/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Plan-Id': planId },
    body: JSON.stringify({ text })
  });
  if (!res.ok) throw new Error(`diagnosis 失败: ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const events = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      if (line.startsWith('data:')) {
        try { events.push(JSON.parse(line.slice(5).trim())); } catch { /* 跳过坏帧 */ }
      }
    }
  }
  const doneEv = events.find((e) => e.type === 'done');
  if (!doneEv) throw new Error('诊断流缺少 done 事件');
  if (/@+META@@|@@PLAN@@|@@CHANGES@@/.test(doneEv.reply || '')) throw new Error('诊断正文残留流式标记');
  return doneEv;
}

async function main() {
  console.log(`—— 演示账号种子：${USERNAME} ——`);
  // 1. 注册（已存在则直接登录）
  let token;
  try {
    const reg = await call('/auth/register', { method: 'POST', body: { username: USERNAME, password: PASSWORD, nickname: '指纹演示员' } });
    token = reg.token;
    console.log('✔ 新账号已注册');
  } catch {
    const login = await call('/auth/login', { method: 'POST', body: { username: USERNAME, password: PASSWORD } });
    token = login.token;
    console.log('ℹ 账号已存在，直接登录');
  }

  // 2. 知识指纹（先落指纹再建计划，诊断开场白才会注入指纹）
  const fp = await call('/me/fingerprint', {
    method: 'POST',
    token,
    body: {
      domains: ['手冲咖啡', '咖啡豆产区风味', '面包烘焙'],
      levelDesc: '手冲会最基础的倒水，了解一点水温概念；面包烘焙做过几次吐司；产区风味完全没概念',
      style: '案例拆解',
      favoriteTitles: [
        '手冲咖啡的水温、研磨度和粉水比到底怎么搭配？',
        '为什么我冲的耶加雪菲没有传说中的柑橘酸质？',
        '做吐司总是发不起来，可能是哪些环节出了问题？',
        '想练盲品，应该按什么顺序喝咖啡产区？'
      ]
    }
  });
  console.log(`✔ 知识指纹已保存（source=${fp.fingerprint.source}）：${fp.fingerprint.domains.map((d) => d.name).join('、')}｜风格 ${fp.fingerprint.style}`);

  // 3. 学习目标与指纹同域 → 开场白会自然带出「兴趣领域」
  const created = await call('/plans', {
    method: 'POST',
    token,
    body: {
      goal: '四周系统学习手冲咖啡，能盲品分辨三大产区的风味差异',
      levelDesc: '家里有 V60 和手磨，只会照视频模仿注水，完全不懂萃取原理',
      dailyHours: 1.5,
      totalWeeks: 3
    }
  });
  const planId = created.session.id;
  console.log(`✔ 计划已创建（开场白注入指纹）：「${created.session.diagnosisChat[0].content.replace(/\s+/g, ' ').slice(0, 60)}…」`);

  // 4. 聊两轮 → 强制收束诊断（演示账号不需要聊满）
  await diagnose(token, planId, '我平时早上手冲一杯，水温就是烧开放一会儿，注水照着视频画圈，好喝不好喝全凭感觉');
  await diagnose(token, planId, '做过几次吐司，对面团状态有点手感，但咖啡的萃取那些概念基本空白');
  const fin = await call('/diagnosis/finish', { method: 'POST', token, planId });
  console.log(`✔ 诊断结论：${fin.diagnosis.level}（${fin.diagnosis.percent}%）`);

  // 5. 生成路径（含学时预算校验），后台自动接资源检索 + 默认路线
  const gen = await call('/plan/generate', { method: 'POST', token, planId });
  const budget = 1.5 * 3 * 7;
  const totalHours = gen.plan.stages.reduce((a, s) => a + s.topics.reduce((x, t) => x + t.hours, 0), 0);
  console.log(`✔ 路径《${gen.plan.title}》：${gen.plan.stages.length} 阶段 / 总学时 ${totalHours}h（预算 ${Math.round(budget)}h，110% 上限 ${Math.floor(budget * 1.1)}h）`);

  // 6. 等待后台：知乎资源结构化回填 + 默认路线
  console.log('   等待知乎资源回填与默认路线（最长 100 秒）…');
  let enriched = null;
  for (let i = 0; i < 33; i += 1) {
    await new Promise((r) => setTimeout(r, 3000));
    enriched = (await call('/state', { token, planId })).session.plan;
    const backfilled = (enriched.stages || []).some((s) => (s.resources || []).some((r) => typeof r === 'object' && /zhihu\.com/.test(String(r.url || ''))));
    if (backfilled && enriched.route?.stations?.length) break;
  }
  const withUrl = (enriched.stages || []).filter((s) => (s.resources || []).some((r) => typeof r === 'object' && /zhihu\.com/.test(String(r.url || '')))).length;
  console.log(`✔ 资源回填 ${withUrl}/${enriched.stages.length} 阶段 · 默认路线：${enriched.route ? `${enriched.route.province} ${enriched.route.stations.length} 站` : '（未生成，可在地图页手动生成）'}`);

  // 7. 第一阶段学习痕迹：开站 + 笔记 + 测验回写掌握度（沙盘长出 3 格、站台卡掌握度环有值）
  const s1 = enriched.stages[0];
  await call('/stages/open', { method: 'POST', token, planId, body: { stageId: s1.id } });
  await call('/notes/save', { method: 'POST', token, planId, body: { stageId: s1.id, raw: '萃取 = 水把咖啡里的可溶物质带出来。**金杯准则**大概 18%~22% 萃取率；过萃会发苦发涩，萃取不足尖酸薄口。\n\n变量三件套：研磨度（越细越快萃取）、水温（越高越快）、时间（越久越快）。V60 常用粉水比 1:15 到 1:17，耶加这类浅烘豆我试了 92 度比 85 度甜感明显。' } });
  const quiz = await call('/quiz/start', { method: 'POST', token, planId, body: { stageId: s1.id, mode: 'questions', config: { choice: 2, short: 1 }, strictness: '适中' } });
  const answers = quiz.quiz.questions.map((q) => ({
    qid: q.id,
    answer:
      q.type === 'choice'
        ? q.options[0]
        : '萃取不足和过萃可以从味道反推：尖酸、水感、余味短是萃取不足，先把研磨调细或提高水温两度；发苦、发涩、烟感重是过萃，反向调。我会一次只动一个变量，记录风味变化，对照风味轮找产区典型调性。'
  }));
  const graded = await call('/quiz/submit', { method: 'POST', token, planId, body: { stageId: s1.id, answers } });
  const upd = graded.quiz.result.masteryUpdate;
  console.log(`✔ 阶段「${s1.name}」测验 ${graded.quiz.result.overall.score} 分 · 掌握度${upd.applied ? `回写 ${upd.topics.length} 个知识点` : `未回写（${upd.reason}）`}`);

  // 8. 汇总
  const state = await call('/state', { token, planId });
  const growthCells = state.session.plan.stages.map((s) => {
    if (s.status === 'reviewed') return 100;
    let c = 0;
    if (s.status && s.status !== 'pending') c += 1;
    if ((state.session.notes[s.id]?.raw || '').trim()) c += 1;
    if (state.session.quizzes.some((q) => q.stageId === s.id && q.status === 'graded' && q.result)) c += 1;
    return c * 25;
  });
  const growth = Math.round(growthCells.reduce((a, b) => a + b, 0) / growthCells.length);
  console.log('\n========== 演示账号就绪 ==========');
  console.log(`账  号：${USERNAME}`);
  console.log(`密  码：${PASSWORD}`);
  console.log(`知  识  指  纹：${fp.fingerprint.domains.map((d) => `${d.name}(${d.weight})`).join('、')}｜${fp.fingerprint.style}`);
  console.log(`计  划：《${enriched.title}》 ${enriched.stages.length} 阶段 · 路线 ${enriched.route?.province || '—'} ${enriched.route?.stations?.length || 0} 站`);
  console.log(`沙  盘  生  长：${growth}%（各站 ${growthCells.join('/')}）`);
  console.log('看点：诊断开场白带指纹证据 / 地图有🌾农田与🌫雾区 / 站台卡有知乎内容与掌握度环 / 我的页护照「手工登记」');
}

main().catch((err) => {
  console.error('✘ 种子失败:', err.message);
  process.exit(1);
});
