// 只读检查生产库：结构、账号、计划、答卷/测验数据、缓存版本
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2], { readOnly: true });

console.log('== 表 ==');
for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) console.log(' -', t.name);

console.log('\n== 用户 ==');
for (const u of db.prepare('SELECT id, username, nickname, created_at FROM users ORDER BY created_at').all()) {
  console.log(` · ${u.username}（${u.nickname || '无昵称'}）创建于 ${u.created_at}`);
}

console.log('\n== 计划与测验数据 ==');
const plans = db.prepare('SELECT id, user_id, title, status, created_at, updated_at, quizzes_json, plan_json FROM plans ORDER BY created_at').all();
for (const p of plans) {
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(p.user_id);
  console.log(` · [${u?.username || p.user_id}] 《${p.title}》 状态=${p.status} 更新=${p.updated_at}`);
  let quizzes = [];
  try { quizzes = JSON.parse(p.quizzes_json || '[]'); } catch { /* 忽略 */ }
  for (const q of quizzes) {
    const info = [`模式=${q.mode}`, `状态=${q.status}`];
    if (q.mode === 'questions') info.push(`题目=${(q.questions || []).length}`, `已存作答=${Array.isArray(q.answers) ? q.answers.length : '无(旧版)'}`);
    if (q.mode === 'chat') info.push(`对话轮=${(q.chat || []).length}`);
    if (q.mode === 'real') info.push(`真题=${q.question ? '已选' : '未选'}`, `草稿=${q.answer ? '已存' : '无'}`);
    if (q.result?.confidence) info.push(`置信k=${q.result.confidence.k}`);
    console.log(`    · 阶段${q.stageId}: ${info.join(' | ')}`);
  }
  // 知乎资源缓存版本
  let zhihuV = new Set();
  try {
    const plan = JSON.parse(p.plan_json || '{}');
    for (const s of plan.stages || []) zhihuV.add(s.zhihu ? s.zhihu.v || '旧版(无v)' : '未检索');
  } catch { zhihuV.add('解析失败'); }
  console.log(`    · 阶段知乎资源版本: ${[...zhihuV].join(', ')}`);
}

const notesRows = db.prepare('SELECT COUNT(*) AS n FROM search_cache').get();
console.log('\nsearch_cache 行数:', notesRows.n);
db.close();
