// P1-2 诊断轮数实测：连聊最多 10 轮，统计 AI 实际在第几轮收束（硬上限第 6 轮必须 done）
// 用法：服务运行中执行 node scripts/verify-diagnosis-rounds.mjs
const BASE = process.env.BASE_URL || 'http://localhost:5065/api';

async function call(pathname, body, token = '', planId = '') {
  const res = await fetch(`${BASE}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(planId ? { 'X-Plan-Id': planId } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${pathname}: ${data.error || res.status}`);
  return data;
}

async function main() {
  const username = `rd_${Math.floor(Math.random() * 1e6)}`;
  const reg = await call('/auth/register', { username, password: 'test123456' });
  const token = reg.token;
  const created = await call('/plans', {
    goal: '考研数学二，想系统刷完高数和线代',
    levelDesc: '本科阶段学过，忘得差不多了',
    dailyHours: 3,
    totalWeeks: 20
  }, token);
  const planId = created.session.id;
  console.log(`账号 ${username} · 计划 ${planId}`);

  const replies = [
    '我本科高数及格线飘过，现在泰勒公式和积分换元都只记得名字了。',
    '每天下班后学 3 小时，周末多一点。',
    '线代当年学得还行，行列式和逆矩阵还有印象，特征值忘了。',
    '目标是过国家线，最好 110 分以上。',
    '我习惯看视频课，跟着做笔记，做题少。',
    '你继续问吧，我想到什么说什么。',
    '没有别的了，就这些情况。'
  ];

  let doneAtRound = 0;
  for (let round = 1; round <= 10; round += 1) {
    const events = [];
    const res = await fetch(`${BASE}/diagnosis/message/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Plan-Id': planId },
      body: JSON.stringify({ text: replies[Math.min(round - 1, replies.length - 1)] })
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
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
    // 流式协议回归：正文里不允许残留标记
    const text = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    const doneEv = events.find((e) => e.type === 'done');
    const leaked = /@@META@@|@@PLAN@@|@@CHANGES@@/.test(text + (doneEv?.reply || ''));
    if (leaked) throw new Error(`第 ${round} 轮正文残留流式标记！`);
    console.log(`第 ${round} 轮: done=${Boolean(doneEv?.done)} 回复「${(doneEv?.reply || '').slice(0, 24)}…」`);
    if (doneEv?.done) {
      doneAtRound = round;
      break;
    }
  }

  if (doneAtRound === 0) {
    console.log('✘ 10 轮内未结束诊断（硬上限未生效）');
    process.exit(1);
  }
  console.log(`✔ 诊断在第 ${doneAtRound} 轮收束（目标 ≤6，邀测最差 17）`);
  process.exit(doneAtRound <= 6 ? 0 : 1);
}

main().catch((err) => {
  console.error('✘', err.message);
  process.exit(1);
});
