// 端到端冒烟测试：注册登录 → 多计划 → 流式诊断 → 规划 → 笔记/XSS → 测验 → 调整 → 复盘 → 登出
// 用法：先启动服务（npm start），再执行 node scripts/smoke-test.mjs
const BASE = process.env.BASE_URL || 'http://localhost:5065/api';

async function call(path, body, token = '', planId = '') {
  const t0 = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(planId ? { 'X-Plan-Id': planId } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} 失败: ${data.error || res.status}`);
  console.log(`✔ ${path} (${Math.round((Date.now() - t0) / 1000)}s)`);
  return data;
}

// 消费 SSE 流式接口，收集全部事件
async function stream(path, body, token, planId) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(planId ? { 'X-Plan-Id': planId } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(`${path} 失败: ${data.error || res.status}`);
  }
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
        try {
          events.push(JSON.parse(line.slice(5).trim()));
        } catch {
          /* 忽略 */
        }
      }
    }
  }
  return events;
}

async function main() {
  console.log('—— 0. 注册测试账号并登录 ——');
  const username = `smoke_${Math.floor(Math.random() * 1e6)}`;
  const reg = await call('/auth/register', { username, password: 'test123456', nickname: '冒烟测试员' });
  const token = reg.token;
  const auth = { token };
  console.log(`   账号: ${username} | userId: ${reg.user.id}`);

  const dup = await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'test123456' })
  });
  if (dup.status !== 400) throw new Error('重复注册应返回 400');
  const badLogin = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'wrong-password' })
  });
  if (badLogin.status !== 400) throw new Error('错误密码登录应返回 400');
  const noAuth = await fetch(`${BASE}/state`);
  if (noAuth.status !== 401) throw new Error('未登录访问应返回 401');
  console.log('✔ 重复注册 400 / 错误密码 400 / 未登录 401 拦截全部正确');

  console.log('—— 0.5 新手指南标记 ——');
  {
    const st0 = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    if (st0.user.onboarded !== false) throw new Error('新账号的 onboarded 应为 false');
    await call('/me/onboarding', {}, token);
    const st1 = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    if (st1.user.onboarded !== true) throw new Error('标记后 /state 的 onboarded 应为 true');
    console.log('✔ 新手指南：新账号默认未看，标记后 /state 同步');
  }

  console.log('—— 0.6 免登录体验（游客模式）——');
  {
    const g1 = await call('/auth/guest', {}, '');
    if (!g1.guest || !g1.token) throw new Error('游客接口应返回 guest:true 与 token');
    if (!String(g1.user.username).startsWith('guest_')) throw new Error('游客用户名应带 guest_ 前缀');
    const gs = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${g1.token}` } }).then((r) => r.json());
    if (gs.user.onboarded !== true) throw new Error('游客应跳过新手指南（onboarded=true）');
    if (!gs.session?.plan?.stages?.length) throw new Error('游客应自带完整示例计划（含阶段）');
    if (!gs.session?.quizzes?.length || !gs.session?.reviews?.length) throw new Error('游客示例计划应含测验与复盘数据');
    // 隔离性：第二个游客是独立账号 + 独立计划，删掉自己的计划不影响第一个
    const g2 = await call('/auth/guest', {}, '');
    if (g2.user.id === g1.user.id) throw new Error('两次游客应是不同账号');
    const g2s = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${g2.token}` } }).then((r) => r.json());
    if (g2s.plans[0].id === gs.plans[0].id) throw new Error('两个游客的计划不应相同');
    await fetch(`${BASE}/plans/${g2s.plans[0].id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${g2.token}` } });
    const gs2 = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${g1.token}` } }).then((r) => r.json());
    if (gs2.plans.length !== 1) throw new Error('另一游客删除计划后，本游客的计划应完好');
    console.log(`✔ 游客 ${g1.user.username}：免注册进入 / 示例计划完整 / 两账号互相隔离`);
  }

  console.log('—— 1. 创建计划 A（多计划支持）——');
  const created = await call(
    '/plans',
    {
      goal: '学会 Python 数据分析，能独立完成销售数据的清洗、统计和可视化',
      levelDesc: '会一点 Excel，完全没写过代码，大学学过一点统计',
      dailyHours: 2,
      totalWeeks: 4
    },
    token
  );
  const planA = created.session.id;
  console.log(`   计划 A: ${planA} | 开场白: ${created.session.diagnosisChat[0].content.slice(0, 30)}…`);

  console.log('—— 2. 创建计划 B 并验证列表/切换 ——');
  const createdB = await call('/plans', { goal: '学会 web 前端，能做出个人主页', dailyHours: 1, totalWeeks: 2 }, token);
  const planB = createdB.session.id;
  const plans = await fetch(`${BASE}/plans`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
  // 新账号注册即自动注入 1 条示例计划（含完整流程数据），加 A/B 共 3 条
  if (plans.plans.length !== 3) throw new Error('应有 3 个计划（示例 + A + B），实际 ' + plans.plans.length);
  if (!plans.plans.some((p) => p.title.includes('示例'))) throw new Error('示例计划缺失');
  console.log(`✔ 计划列表: ${plans.plans.map((p) => `${p.id.slice(0, 8)}(${p.status})`).join(' / ')}`);

  console.log('—— 3. 流式诊断聊天（计划 A）——');
  const diagEvents = await stream('/diagnosis/message/stream', { text: '平时用 Excel 拉过销售表，会用 SUM 和 VLOOKUP，透视表不熟，没写过代码' }, token, planA);
  const deltas = diagEvents.filter((e) => e.type === 'delta');
  const doneEv = diagEvents.find((e) => e.type === 'done');
  if (!doneEv) throw new Error('流式诊断缺少 done 事件');
  console.log(`✔ 流式事件 ${diagEvents.length} 个（delta ${deltas.length} 次）`);
  console.log(`   AI 回复: ${doneEv.reply.slice(0, 40)}… | 诊断结束: ${doneEv.done}`);
  let diagnosis = doneEv.done ? doneEv.diagnosis : null;

  if (!diagnosis) {
    const fin = await call('/diagnosis/finish', null, token, planA);
    diagnosis = fin.diagnosis;
  }
  console.log(`   诊断结论: ${diagnosis.level} (${diagnosis.percent}%)`);

  console.log('—— 4. 流式规划生成 ——');
  const planEvents = await stream('/plan/generate/stream', null, token, planA);
  const planEv = planEvents.find((e) => e.type === 'plan');
  if (!planEv) throw new Error('流式规划缺少 plan 事件');
  const narrationDeltas = planEvents.filter((e) => e.type === 'delta');
  console.log(`✔ 规划思路流式输出 ${narrationDeltas.length} 帧:`);
  console.log(`   ${planEv.narration.slice(0, 60).replaceAll('\n', ' ')}…`);
  console.log('   路径《%s》：%d 个阶段', planEv.plan.title, planEv.plan.stages.length);

  console.log('—— 4.5 知乎开放平台资源检索 + 缓存去重 ——');
  const quotaBefore = await fetch(`${BASE}/zhihu/quota`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
  if (!quotaBefore.configured) {
    console.log('⚠ 未配置 ZHIHU_ACCESS_SECRET，跳过知乎资源用例（预期行为：功能降级提示）');
    const degraded = await call('/zhihu/related', { stageId: planEv.plan.stages[0].id }, token, planA);
    if (!['unconfigured', 'empty', 'degraded'].includes(degraded.status)) throw new Error(`未配置密钥时应降级返回，实际 ${degraded.status}`);
    console.log(`✔ 未配置密钥时正确降级（status=${degraded.status}）`);
  } else {
    const s1z = planEv.plan.stages[0];
    const res1 = await call('/zhihu/related', { stageId: s1z.id }, token, planA);
    if (!['ok', 'degraded', 'empty'].includes(res1.status)) throw new Error(`知乎资源检索异常: ${res1.status} ${res1.message || ''}`);
    console.log(`✔ 阶段「${res1.stageName}」检索到 ${res1.items.length} 条资源（status=${res1.status}）`);
    const bad = res1.items.find((it) => !it.url || !it.title);
    if (bad) throw new Error('资源项缺少标题或链接');
    if (res1.items.some((it) => /<em>|<\/em>/.test(it.summary))) throw new Error('摘要含未剥离的 <em> 标签');
    console.log('✔ 资源字段完整、摘要已剥离高亮标签');
    // 第二次调用应命中服务端缓存：额度用量不增加
    await call('/zhihu/related', { stageId: s1z.id }, token, planA);
    const quotaAfter = await fetch(`${BASE}/zhihu/quota`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    const grew = quotaAfter.items.some((q, i) => q.used > (quotaBefore.items[i]?.used ?? 0));
    if (grew) throw new Error('重复调用未命中缓存，额度被重复消耗');
    console.log('✔ 重复调用命中 24h 缓存，额度用量未增加');
  }

  console.log('—— 5. 笔记保存 + XSS 消毒 + 缺口检测 ——');
  const s1 = planEv.plan.stages[0];
  await call(
    '/notes/save',
    { stageId: s1.id, raw: '变量像标签。<script>alert(1)</script><img onerror=alert(2)> range 怎么用？' },
    token,
    planA
  );
  const stateA = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${token}`, 'X-Plan-Id': planA } }).then((r) => r.json());
  const rawNote = stateA.session.notes[s1.id].raw;
  if (rawNote.includes('<script>') || rawNote.includes('onerror')) throw new Error('XSS 未被消毒');
  console.log('✔ XSS 消毒通过（script/onerror 已剥离，markdown 保留）');
  const gaps = await call('/notes/gaps', { stageId: s1.id }, token, planA);
  console.log(`   缺口: ${gaps.gaps.gaps.map((g) => `[${g.severity}]${g.topic}`).join(' ') || '无'}`);

  console.log('—— 6. 出题式测验 + 交卷回写 ——');
  const quiz = await call('/quiz/start', { stageId: s1.id, mode: 'questions', config: { choice: 2, judge: 1, short: 1 }, strictness: '严格' }, token, planA);
  if (quiz.quiz.questions.length !== 4) throw new Error('按配置出题数量不符: ' + quiz.quiz.questions.length);
  if (quiz.quiz.strictness !== '严格') throw new Error('严格度未存储');
  console.log('✔ 配置化出题: 4 题（choice×2/judge×1/short×1）· 严格度=严格');
  const beforeText = quiz.quiz.questions[0].question;
  const swapped = await call('/quiz/swap', { stageId: s1.id, qid: quiz.quiz.questions[0].id }, token, planA);
  if (swapped.quiz.questions[0].question === beforeText) throw new Error('单题换题未生效');
  console.log('✔ 单题换题生效');
  const answers = quiz.quiz.questions.map((q) => ({
    qid: q.id,
    answer: q.type === 'choice' ? q.options[0] : q.type === 'judge' ? '正确' : '变量是指向值的名称；range(3) 生成 0,1,2 不含 3；append 尾部添加元素'
  }));
  const graded = await call('/quiz/submit', { stageId: s1.id, answers }, token, planA);
  console.log(`✔ 测验得分: ${graded.quiz.result.overall.score} 分（掌握度已回写）`);
  if (!Array.isArray(graded.quiz.answers) || graded.quiz.answers.length !== quiz.quiz.questions.length) {
    throw new Error('答卷未完整落库（quiz.answers 缺失或条数不符）');
  }
  console.log(`✔ 答卷已落库: ${graded.quiz.answers.length} 道作答记录（复盘回放可用）`);

  console.log('—— 6.5 以答代考（知乎真题）——');
  {
    const s1r = planEv.plan.stages[0];
    const startRes = await call('/quiz/start', { stageId: s1r.id, mode: 'real' }, token, planA);
    if (startRes.status === 'empty') {
      console.log(`⚠ 真题检索为空（降级路径正确）：${startRes.message}`);
    } else {
      const realQuiz = startRes.quiz;
      if (!realQuiz?.candidates?.length) throw new Error('以答代考返回异常：缺少候选真题');
      console.log(`✔ 挑到 ${realQuiz.candidates.length} 道真题：${realQuiz.candidates[0].title.slice(0, 30)}…`);
      for (const q of realQuiz.candidates) {
        if (!/zhihu\.com\/question\//.test(q.url)) throw new Error(`候选不是问题页：${q.url}`);
      }
      console.log('✔ 全部候选均为知乎问题页链接');
      const picked = await call('/quiz/real/pick', { stageId: s1r.id, index: 0 }, token, planA);
      if (!picked.quiz.question?.url) throw new Error('选题后缺少 question');
      const draft =
        '先说结论：学 ' + s1r.name + ' 最容易踩的坑是只看不练。我自己就是例子，看了三天教程一行代码没写，' +
        '感觉都懂了，动手全忘。后来改成每学一个概念就写一个小例子，比如学循环就写一个打印九九乘法表，' +
        '学列表就写一个购物车增删改。两周下来明显感觉不一样了：概念会自己串起来，报错也不慌了，' +
        '因为每个错都亲手踩过一遍。建议先把官方文档的最小例子跑通，再自己改一遍参数看变化。';
      const graded = await call('/quiz/real/grade', { stageId: s1r.id, answer: draft }, token, planA);
      const result = graded.quiz.result;
      if (!result?.overall || !Array.isArray(result.topicScores)) throw new Error('预审结果结构不完整');
      console.log(`✔ 预审得分 ${result.overall.score} 分（publishReady=${result.publishReady}，掌握度已回写）`);
      const conf = result.confidence;
      if (!conf || !Array.isArray(conf.runs) || conf.runs.length !== conf.k || conf.k < 1) {
        throw new Error('置信区间结构不完整');
      }
      if (conf.k >= 2 && (typeof conf.ci !== 'number' || conf.ci < 0 || typeof conf.edge !== 'boolean')) {
        throw new Error('K≥2 时 CI/edge 计算异常');
      }
      console.log(`✔ 置信区间: ${result.overall.score} ± ${conf.ci ?? '—'}（k=${conf.k}，σ=${conf.sigma ?? '—'}，edge=${conf.edge}，reliable=${conf.reliable}）`);
      // 社区基准：评分对照了该问题下的知乎回答摘要（接口不可用时如实降级，不出假数据）
      const community = graded.quiz.community;
      if (!community || !['ok', 'empty', 'degraded', 'unavailable', 'unconfigured'].includes(community.status)) {
        throw new Error('缺少社区参考状态（quiz.community）');
      }
      if (community.items.some((it) => !/^https?:\/\/(www\.)?zhihu\.com\//.test(it.url) || !it.summary)) {
        throw new Error('社区回答摘要缺少摘要，或链接不是知乎域名');
      }
      console.log(`✔ 社区参考: status=${community.status}，${community.items.length} 条回答摘要`);
      const diff = result.communityDiff;
      if (!diff || !Array.isArray(diff.covered) || !Array.isArray(diff.missing)) throw new Error('缺少社区对照结论（communityDiff）');
      // 抗噪回写：评审不可信 → 不回写；可信 → 权重落在 [0.1, 0.85]，掌握度按该权重精确融合
      const upd = result.masteryUpdate;
      if (!upd || typeof upd.applied !== 'boolean' || !Array.isArray(upd.topics)) throw new Error('缺少掌握度回写记录（masteryUpdate）');
      if (upd.applied !== (conf.reliable !== false)) throw new Error(`回写开关与评审可信度不一致（applied=${upd.applied}，reliable=${conf.reliable}）`);
      for (const t of upd.topics) {
        const expect = Math.round(t.before * (1 - t.weight) + t.score * t.weight);
        if (!(t.weight >= 0.1 && t.weight <= 0.85) || t.after !== expect) throw new Error(`回写计算异常：${JSON.stringify(t)}`);
      }
      console.log(
        `✔ 掌握度${upd.applied ? `按评审置信度加权回写（权重 ${[...new Set(upd.topics.map((t) => t.weight))].join(' / ')}）` : '未回写（评审不可信，结果仅供参考）'}`
      );
      // 判定与第二裁判：非边缘按均分；边缘且第二裁判可用 → 同侧落定 / 异侧维持边缘
      if (!['pass', 'fail', 'borderline'].includes(conf.verdict)) throw new Error(`判定值异常：${conf.verdict}`);
      const second = result.secondJudge;
      if (conf.edge && conf.reliable && second.status === 'ok') {
        const sameSide = (second.score >= 60) === (conf.mean >= 60);
        if (sameSide === (conf.verdict === 'borderline')) throw new Error('第二裁判结论与判定结果不一致');
        console.log(
          `✔ 第二裁判（知乎直答 ${second.model}）：${second.score} 分 → ${conf.verdict === 'borderline' ? '与主评审分歧，维持边缘' : `一致，判定 ${conf.verdict}`}（综合 ${conf.finalScore} 分）`
        );
      } else {
        console.log(`   第二裁判未触发（edge=${conf.edge}，reliable=${conf.reliable}，status=${second.status}）`);
      }
    }
  }

  console.log('—— 7. 流式动态调整 ——');
  const adjEvents = await stream('/plan/adjust/stream', null, token, planA);
  const adjDone = adjEvents.find((e) => e.type === 'done');
  if (!adjDone) throw new Error('流式调整缺少 done 事件');
  console.log(`✔ 调整思路: ${adjDone.summary.slice(0, 50)}…`);
  console.log(`   已应用 ${adjDone.applied.length} 处改动`);

  console.log('—— 8. 复盘沉淀经验 ——');
  const rev = await call('/review', { stageId: s1.id }, token, planA);
  console.log(`   错误经验 ${rev.review.errorLessons.length} 条 / 正面经验 ${rev.review.positiveLessons.length} 条`);

  console.log('—— 8.5 经验库管理 + 热榜探索 ——');
  {
    // 手动添加 → 校验落库 → 删除
    const added = await call('/experiences', { type: 'error', title: '冒烟测试经验条目', detail: '自动化写入，稍后删除' }, token, planA);
    const manual = added.experiences.find((e) => e.source === '手动添加');
    if (!manual) throw new Error('手动经验未落库');
    const del = await fetch(`${BASE}/experiences/${encodeURIComponent(manual.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, 'X-Plan-Id': planA }
    });
    if (!del.ok) throw new Error('删除经验失败');
    const afterDel = await fetch(`${BASE}/experiences`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Plan-Id': planA }
    }).then((r) => r.json());
    if (afterDel.experiences.some((e) => e.id === manual.id)) throw new Error('删除经验未生效');
    console.log(`✔ 经验库手动添加/移除正常（当前 ${afterDel.experiences.length} 条）`);

    // 热榜探索（配了知乎密钥才调用）
    const quota = await fetch(`${BASE}/zhihu/quota`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    if (quota.configured) {
      const ins = await call('/inspire', { direction: '想学点编程' }, token, planA);
      if (!Array.isArray(ins.items)) throw new Error('/inspire 返回结构异常');
      console.log(`✔ 热榜探索: status=${ins.status}，${ins.items.length} 个方向卡片${ins.items[0] ? `（首个目标：${ins.items[0].goal.slice(0, 20)}…）` : ''}`);
    } else {
      console.log('⚠ 未配置知乎密钥，跳过热榜探索用例');
    }
  }

  console.log('—— 8.6 手动编辑知识点 + 学习地图路线 ——');
  {
    const freshState = await fetch(`${BASE}/state`, { headers: { Authorization: `${token}`, 'X-Plan-Id': planA } }).then((r) => r.json());
    const s1m = freshState.session.plan.stages[0];
    const before = s1m.topics.length;
    const edited = await call('/plan/manual-edit', { stageId: s1m.id, action: 'add_topic', name: '冒烟补漏知识点', hours: 2 }, token, planA);
    const editedStage = edited.plan.stages.find((x) => x.id === s1m.id);
    if (!editedStage || editedStage.topics.length !== before + 1) throw new Error(`手动新增知识点未生效（before=${before}，after=${editedStage ? editedStage.topics.length : '阶段不存在'}）`);
    const wk = await call('/plan/manual-edit', { stageId: s1m.id, action: 'set_weeks', weeks: 2 }, token, planA);
    if (wk.plan.stages.find((x) => x.id === s1m.id).weeks !== 2) throw new Error('周数调整未生效');
    console.log('✔ 手动编辑知识点与周数正常');
    const rt = await call('/plan/route', { province: '云南' }, token, planA);
    if (rt.route.stations.length !== rt.route.stations.map((x) => x.stageId).length || rt.route.stations.length !== edited.plan.stages.length) {
      throw new Error('学习路线站点数与阶段数不一致: ' + rt.route.stations.length);
    }
    console.log('✔ 学习路线生成: ' + rt.route.stations.map((x) => x.place).join(' → '));

    // 毕业旅行攻略：知乎检索 → AI 编排；每条推荐都必须带该站的来源
    const tv = await call('/plan/travel', {}, token, planA);
    const travel = tv.travel;
    if (!travel?.days?.length) throw new Error('攻略缺少每日行程');
    const stops = travel.days.flatMap((d) => d.stops);
    if (!stops.length || stops.some((s) => !s.refs.length)) throw new Error('存在没有来源的推荐');
    for (const d of travel.days) {
      const srcPlaces = d.stops.flatMap((s) => s.refs).map((r) => travel.sources.find((x) => x.idx === r)?.place);
      if (srcPlaces.some((p) => p !== d.station && p !== travel.province)) throw new Error(`第${d.day}天引用了其他站点的材料`);
    }
    console.log(`✔ 毕业旅行攻略: 《${travel.title}》${travel.days.length} 天 ${stops.length} 条推荐 · 来源 ${travel.sources.length} 条 · 检索 ${travel.stats.fetched} 条${travel.stats.failed.length ? `（失败 ${travel.stats.failed.length}）` : ''}`);
  }

  console.log('—— 8.7 自主编辑：草稿 diff / 变更集 / 推荐 / 删阶段清理 / 答疑坊方案 ——');
  {
    const getState = () => fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${token}`, 'X-Plan-Id': planA } }).then((r) => r.json());
    const pick = (st) => ({ id: st.id, name: st.name, goal: st.goal || '', weeks: st.weeks, topics: st.topics.map((t) => ({ id: t.id, name: t.name, hours: t.hours, why: t.why || '' })) });
    const stages0 = (await getState()).session.plan.stages;
    const s1 = stages0[0];
    // 草稿：阶段 1 改名 + 改周期；知识点 1 改名改学时；阶段 2 的第一个知识点移到阶段 1；删阶段 1 末尾知识点；新增知识点；末尾新增阶段
    const draft = stages0.map(pick);
    draft[0].name = `${draft[0].name}·改`;
    draft[0].weeks = Math.min(8, draft[0].weeks + 1);
    draft[0].topics[0] = { ...draft[0].topics[0], name: `${draft[0].topics[0].name}进阶`, hours: (draft[0].topics[0].hours || 2) + 1 };
    const moved = draft[1].topics.shift();
    draft[0].topics.splice(1, 0, moved);
    if (draft[0].topics.length > 2) draft[0].topics.pop();
    draft[0].topics.push({ id: 'new-topic-a', name: '冒烟新增知识点', hours: 3, why: '编辑器加的' });
    draft.push({ id: 'new-stage-z', name: '冒烟新增阶段', goal: '编辑器加的阶段', weeks: 1, topics: [{ id: 'new-stage-z-t1', name: '新增阶段的知识点', hours: 2, why: '' }] });
    const ed = await call('/plan/edit', { stages: draft }, token, planA);
    if (ed.skipped.length) throw new Error('草稿保存有未生效项：' + JSON.stringify(ed.skipped));
    const after = ed.plan.stages;
    const a0 = after.find((st) => st.id === s1.id);
    if (a0.name !== draft[0].name || a0.weeks !== draft[0].weeks) throw new Error('阶段改名 / 周期未生效');
    if (!a0.topics.some((t) => t.id === 'new-topic-a' && t.hours === 3)) throw new Error('新增知识点未生效或 id 未沿用');
    if (!a0.topics.some((t) => t.id === moved.id)) throw new Error('跨阶段移动未生效');
    if (a0.topics.some((t) => t.name === stages0[0].topics[0].name)) throw new Error('知识点改名未生效');
    if (!after.some((st) => st.id === 'new-stage-z' && st.topics.length === 1 && st.topics[0].id === 'new-stage-z-t1')) throw new Error('新增阶段未生效或 id 未沿用');
    if (after[after.length - 1].id !== 'new-stage-z') throw new Error('新增阶段位置不对');
    for (let i = 1; i < after.length; i += 1) {
      if (new Date(after[i].start) <= new Date(after[i - 1].start)) throw new Error('保存后日程未重排');
    }
    console.log(`✔ 草稿保存：${ed.applied.length} 处修改（阶段改名改周期 / 知识点改名改学时 / 新增 / 移动 / 删除 / 新增阶段），草稿 id 全部沿用`);

    // 非法草稿：某阶段 0 个知识点 → 400 + issues
    const bad = after.map(pick);
    bad[0].topics = [];
    const badRes = await fetch(`${BASE}/plan/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Plan-Id': planA }, body: JSON.stringify({ stages: bad }) });
    const badData = await badRes.json();
    if (badRes.status !== 400 || !Array.isArray(badData.issues) || !badData.issues.length) throw new Error('非法草稿应返回 400 + issues');
    console.log('✔ 非法草稿被拦截：' + badData.issues[0]);

    // 变更集：无效 id 记入 skipped 并说明原因，其余照常生效
    const ch = await call('/plan/changes', { changes: [{ type: 'update_topic', stageId: s1.id, topicId: 'no-such-topic', hours: 3 }, { type: 'update_topic', stageId: s1.id, topicId: 'new-topic-a', hours: 5 }], source: 'tutor' }, token, planA);
    if (ch.skipped.length !== 1 || !ch.skipped[0].reason) throw new Error('无效变更应记入 skipped 并说明原因');
    if (!ch.plan.stages.find((st) => st.id === s1.id).topics.some((t) => t.id === 'new-topic-a' && t.hours === 5)) throw new Error('有效变更未生效');
    console.log('✔ 变更集：无效 id → skipped（' + ch.skipped[0].reason + '），有效项生效');

    // 看山为阶段推荐候选知识点（不落库、不与已有重复）
    const sug = await call('/plan/suggest-topics', { stageId: s1.id }, token, planA);
    if (!Array.isArray(sug.topics) || sug.topics.length < 1 || sug.topics.length > 5) throw new Error('推荐知识点数量异常');
    const curNames = new Set(ch.plan.stages.find((st) => st.id === s1.id).topics.map((t) => t.name));
    if (sug.topics.some((t) => curNames.has(t.name))) throw new Error('推荐与已有知识点重复');
    console.log(`✔ 看山推荐知识点：${sug.topics.map((t) => `${t.name}（${t.hours}h）`).join(' / ')}`);

    // 删除阶段 1（有笔记 / 测验 / 复盘记录）→ 清理 + 路线与攻略标记 + 编辑历史
    const before = (await getState()).session;
    const rm = await call('/plan/changes', { changes: [{ type: 'remove_stage', stageId: s1.id }], source: 'manual' }, token, planA);
    const afterState = (await getState()).session;
    if (afterState.notes[s1.id]) throw new Error('删阶段后笔记未清理');
    if (afterState.quizzes.some((q) => q.stageId === s1.id)) throw new Error('删阶段后测验未清理');
    if (afterState.reviews.some((q) => q.stageId === s1.id)) throw new Error('删阶段后复盘未清理');
    if (afterState.plan.route?.needsRefresh !== true) throw new Error('删阶段后路线未标记需更新');
    if (afterState.plan.travel?.stale !== true) throw new Error('删阶段后攻略未标记过期');
    if (!afterState.plan.editHistory?.some((h) => h.source === 'manual')) throw new Error('编辑历史未记录');
    console.log(`✔ 删除阶段「${s1.name}」（原有笔记：${before.notes[s1.id] ? '有' : '无'}）：笔记 / 测验 / 复盘已清理，路线与攻略标记为需更新，编辑历史已记录`);

    // 答疑坊对话改计划：方案 → 确认应用（模型有随机性：没产出方案时只提示不失败）
    const cur = afterState.plan.stages[0];
    const target = cur.topics[cur.topics.length - 1];
    const events = await stream('/tutor/ask/stream', { question: `帮我把「${cur.name}」这个阶段里「${target.name}」的学时改成 4 小时，其他都不要动`, history: [], context: { planTitle: afterState.plan.title } }, token, planA);
    const prop = events.find((e) => e.type === 'proposal');
    if (prop?.changes?.length) {
      if (prop.changes.some((c) => c.type !== 'update_topic' || c.topicId !== target.id)) throw new Error('方案引用了无关的变更');
      await call('/plan/changes', { changes: prop.changes, source: 'tutor' }, token, planA);
      const fin = (await getState()).session.plan.stages.find((st) => st.id === cur.id).topics.find((t) => t.id === target.id);
      if (fin.hours !== 4) throw new Error('方案应用后学时未变');
      console.log(`✔ 答疑坊方案 → 应用：${prop.items.join('；')}`);
    } else {
      console.log('⚠ 本轮答疑坊未产出方案（模型随机性），跳过应用断言');
    }
  }

  console.log('—— 8.8 答疑坊找资料（知乎检索）——');
  {
    const events = await stream('/tutor/ask/stream', { question: '帮我找一些知乎上关于 Python 列表与字典入门的资料', history: [], context: { planTitle: '冒烟测试' } }, token, planA);
    const src = events.find((e) => e.type === 'sources');
    if (!src || !Array.isArray(src.items) || src.items.length === 0) {
      console.log('⚠ 本轮未检到资料（模型随机性或接口限流），跳过断言');
    } else {
      if (src.items.some((it) => !/zhihu\.com\//.test(it.url))) throw new Error('资料来源不是知乎链接');
      const reply = events.filter((e) => e.type === 'delta').map((e) => e.text).pop() || '';
      if (/\[\d+\]/.test(reply)) {
        console.log('✔ 回答带编号引用');
      } else {
        console.log('⚠ 回答未带编号引用（模型随机性）');
      }
      console.log(`✔ 答疑坊找资料：${src.items.length} 条知乎内容（首个：${src.items[0].title.slice(0, 24)}…）`);
    }
  }

  console.log('—— 9. 多计划数据隔离（切到计划 B 应无测验数据）——');
  const stateB = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${token}`, 'X-Plan-Id': planB } }).then((r) => r.json());
  if (stateB.session.quizzes.length !== 0 || stateB.session.experiences.length !== 0) {
    throw new Error('计划 B 数据应与计划 A 隔离');
  }
  console.log('✔ 计划间数据隔离正确');

  console.log('—— 10. 删除计划 B + 登出 Token 失效 ——');
  const del = await fetch(`${BASE}/plans/${planB}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  if (!del.ok) throw new Error('删除计划失败');
  await call('/auth/logout', null, token);
  const afterLogout = await fetch(`${BASE}/state`, { headers: { Authorization: `Bearer ${token}` } });
  if (afterLogout.status !== 401) throw new Error('登出后旧 token 应失效（401）');
  console.log('✔ 计划删除与登出失效全部正确');

  console.log('—— 全部通过 ——');
}

main().catch((err) => {
  console.error('✘ 冒烟测试失败:', err.message);
  process.exit(1);
});
