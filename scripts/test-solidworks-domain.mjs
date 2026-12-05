// Solidworks 场景实测：验证学习页资源与以答代考选题的领域一致性（不应出现 Blender 等其他工具）
const BASE = process.env.BASE_URL || 'http://localhost:5065/api';

async function call(path, body, token, planId, method = 'POST') {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(planId ? { 'X-Plan-Id': planId } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} 失败: ${data.error || res.status}`);
  return data;
}

const BAD_TOOLS = ['blender', 'maya', 'fusion', '犀牛', 'rhino', '3ds max', 'c4d', 'sketchup', '建模软件推荐'];

function checkDomain(items, kind) {
  const bad = items.filter((it) => BAD_TOOLS.some((b) => `${it.title}${it.summary || ''}`.toLowerCase().includes(b)));
  const solid = items.filter((it) => /solidworks|sw|工程图|草图|装配|钣金/i.test(it.title));
  console.log(`${kind}: 共 ${items.length} 条，其中明确 Solidworks 相关 ${solid.length} 条，疑似其他工具污染 ${bad.length} 条`);
  for (const it of items.slice(0, 5)) console.log(`  · ${String(it.title).slice(0, 44)}`);
  if (bad.length) {
    console.log('  ⚠ 污染项:', bad.map((b) => String(b.title).slice(0, 36)));
  }
  return bad.length === 0;
}

async function main() {
  console.log('—— 注册 Solidworks 测试账号 ——');
  const username = `sw_${Math.floor(Math.random() * 1e6)}`;
  const reg = await call('/auth/register', { username, password: 'test123456', nickname: 'SW测试员' });
  const token = reg.token;

  console.log('—— 创建 Solidworks 计划并完成诊断 ——');
  const created = await call('/plans', {
    goal: 'Solidworks工程建模，能独立完成零件建模、装配体和出工程图',
    levelDesc: '机械专业，会看 CAD 二维图纸，没用过任何三维软件',
    dailyHours: 2,
    totalWeeks: 4
  }, token);
  const planA = created.session.id;
  await call('/diagnosis/message', { text: '我机械专业的，平时上课用 AutoCAD 画二维图，三维软件一个都没碰过，不过看同学用过 SolidWorks 感觉界面挺直观' }, token, planA);
  await call('/diagnosis/finish', null, token, planA);
  console.log('—— 生成学习路径 ——');
  const gen = await call('/plan/generate', null, token, planA);
  console.log(`路径《${gen.plan.title}》：${gen.plan.stages.map((s) => s.name).join(' / ')}`);

  console.log('—— 等待规划钩子的资源批量检索（后台异步） ——');
  await new Promise((r) => setTimeout(r, 12000));
  const state = await call('/state', null, token, planA, 'GET');
  const s1 = state.session.plan.stages[0];

  console.log(`\n—— 检查阶段「${s1.name}」的知乎资源 ——`);
  const related = await call('/zhihu/related', { stageId: s1.id }, token, planA);
  console.log(`检索词生效（status=${related.status}）`);
  const ok1 = checkDomain(related.items, '学习页资源');

  console.log(`\n—— 以答代考选题（阶段：${s1.name}） ——`);
  const realStart = await call('/quiz/start', { stageId: s1.id, mode: 'real' }, token, planA);
  if (realStart.status === 'empty') {
    console.log(`⚠ 两轮选题后仍为空：${realStart.message}`);
    process.exit(2);
  }
  console.log(`关键词: ${(realStart.quiz.keywords || []).join(' / ')}`);
  const ok2 = checkDomain(realStart.quiz.candidates, '以答代考真题');

  console.log(`\n—— 结论：${ok1 && ok2 ? '✅ 领域一致性通过，无跨工具污染' : '❌ 仍存在跨工具污染'} ——`);
  process.exit(ok1 && ok2 ? 0 : 1);
}

main().catch((err) => {
  console.error('✘ 实测失败:', err.message);
  process.exit(1);
});
