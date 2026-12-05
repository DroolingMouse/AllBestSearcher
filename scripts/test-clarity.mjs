// GCS 门控纯函数单测（不调 LLM）：M2 探测/短路判定/相关性评分
// 用法：node scripts/test-clarity.mjs
import { probeText, isObviousVague } from '../server/clarity.js';

// 相关性评分与 clarify.js 保持同一口径（复制以避免导入私有依赖；改动需两处同步）
const OUTCOME_WORDS = /做出|完成|独立|通过|考出|上线|发布|拿到|剪出|写出|跑通|学会|掌握|整理|分析|deploy/i;
const QUANT_WORDS = /\d|一周|两周|三|四周|八篇|十|半月|每天|每周|首|份|篇|个作品|张图表/;
function relevanceScore(goalText, concrete) {
  const probe = probeText(goalText);
  let r = concrete ? 55 : 35; // LLM 判定"可直接排课"是主信号
  if (probe.domain !== 'none') r += 10;
  if (OUTCOME_WORDS.test(goalText)) r += 15;
  if (QUANT_WORDS.test(goalText)) r += 15;
  if (goalText.length >= 12) r += 5;
  return Math.min(100, r);
}

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const CASES = [
  // [输入, 期望 domain, 期望 isObviousVague, 说明]
  ['我想学东西，但是我不知道学什么，我不知道我什么水平', 'none', true, '邀测事故输入：应被 M2 短路进澄清层'],
  ['随便学点什么，充实一下自己', 'none', true, '无领域词+模糊语'],
  // M2 是关键词级：Excel 命中可操作词 → 不短路，最终档位由 M1 语义修正（类别级→mixed）
  ['我想学编程，能独立做出个人主页，会 Excel 函数，为了转行，每天 2 小时', 'operable', false, '关键词级命中可操作词：不短路，交给 M1'],
  ['两周入门 Python 自动化办公，能写脚本批量处理 Excel', 'operable', false, '可操作级：不短路'],
  ['雅思写作 7 分', 'operable', false, '简洁高手：不因字数惩罚（f3 已删）'],
  // 无模糊语 → 不短路（M2 保守），交给 M1 语义判
  ['编程我放弃了', 'none', false, '后置否定：编程被否定，无模糊语不短路'],
  ['不想学编程，想学点设计', 'category', false, '前置否定取消编程，但设计仍命中'],
  ['我不是不想学编程', 'none', false, '双重否定：保守取消命中（交给 M1 语义判），不误伤成“明确不学”'],
];

for (const [text, wantDomain, wantVague, note] of CASES) {
  const probe = probeText(text);
  const vague = isObviousVague(probe);
  const okDomain = probe.domain === wantDomain;
  // 误伤判定只约束“不要把有领域词的输入判成明显模糊”
  const okVague = wantVague ? vague === true : vague === false;
  check(`${text.slice(0, 18)}… domain=${probe.domain}（期望 ${wantDomain}）`, okDomain, note);
  check(`  └ 短路=${vague}（期望 ${wantVague}）`, okVague);
}

// 相关性阈值与晋升判定（promoted = 用户已表态 && concrete && relevance ≥ 60）
const PROMO = [
  ['用四周时间完成八篇三百字以上的短文，主题自选，重点是把想法写清楚', true, true, true, '写作类具体目标（词表外）：表态后 concrete+产出+量化 → 应晋升（词表不再封顶）'],
  ['学会用AI搜索工具完成一次主题调研，并整理出一份可复用的提问模板', true, true, true, 'AI 工具类具体目标：应晋升'],
  ['Python 自动化办公入门', false, true, false, '可操作但 LLM 未标可排课：不晋升（晋升权在 concrete）'],
  ['每周写一篇300字左右的气象科普短文', true, false, false, '首轮用户未表态：分数再高也不晋升（收敛要聊出来）'],
  ['学点东西', false, true, false, '无领域词：不应晋升'],
  ['编程', false, true, false, '类别级非具体：不应晋升']
];
for (const [goal, concrete, hadInput, wantPromoted, note] of PROMO) {
  const r = relevanceScore(goal, concrete);
  const promoted = hadInput && concrete && r >= 60;
  check(`相关性 ${r} 分「${goal.slice(0, 14)}…」晋升=${promoted}（期望 ${wantPromoted}）`, promoted === wantPromoted, note);
}

// 硬门语义（档位由 D1 决定，不经分数）——规则自检
const bandOf = (d1, readiness) => (d1 === 0 ? 'clarify' : d1 === 1 ? 'mixed' : readiness >= 55 ? 'diagnose' : 'diagnose-ask');
check('D1=0 → clarify（硬门）', bandOf(0, 100) === 'clarify');
check('D1=1 → mixed（即使 readiness=100）', bandOf(1, 100) === 'mixed');
check('D1=2 + readiness=0 → diagnose-ask（仍进诊断）', bandOf(2, 0) === 'diagnose-ask');
check('D1=2 + readiness=87 → diagnose', bandOf(2, 87) === 'diagnose');

console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
