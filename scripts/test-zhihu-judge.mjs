// 以答代考「社区基准 + 第二裁判」接口自检：真实调用知乎开放平台（会消耗少量额度）
// 用法：node scripts/test-zhihu-judge.mjs [--full] [模型档位...]
//   默认：问题下回答摘要 ×1 + 两个直答模型各评审一次（约消耗 1 次问题发现 + 2 次直答额度）
//   --full：再跑一次完整的 gradeRealAnswer（K=3 次 DeepSeek 评审；落在边缘时再调 1 次直答）
//   指定模型档位（如 zhida-fast-1p5）则只测该档位
import 'dotenv/config';
import { performance } from 'node:perf_hooks';
import { questionAnswers, zhidaChat, isZhihuConfigured } from '../server/zhihu.js';
import { SECOND_JUDGE_SYSTEM, realQuizSecondJudgePrompt } from '../server/prompts.js';
import { gradeRealAnswer, parseSecondJudge } from '../server/realquiz.js';

const FULL = process.argv.includes('--full');
const ZHIDA_MODELS_ALL = ['zhida-fast-1p5', 'zhida-thinking-1p5'];
const ZHIDA_MODELS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const models = ZHIDA_MODELS.length ? ZHIDA_MODELS : ZHIDA_MODELS_ALL;

const stage = {
  id: 's2',
  name: 'pandas数据清洗',
  topics: [
    { id: 's2t1', name: 'Series与DataFrame', mastery: 55, hours: 2 },
    { id: 's2t2', name: '数据筛选与排序', mastery: 40, hours: 3 },
    { id: 's2t3', name: '缺失值与重复值处理', mastery: 35, hours: 4 }
  ]
};
const question = { title: '如果利用pandas处理多列数据条件筛选？', url: 'https://www.zhihu.com/question/457214394' };
const answer =
  '先说结论：多列条件筛选用布尔索引组合最直接，例如 df[(df.区域=="华东") & (df.销售额>5000)]。' +
  '要点是条件之间用 & 连接且各自加括号，不能用 and；我刚开始就因为漏了括号报错，查了半天。' +
  '如果组合经常复用，可以先用 mask = (df.区域=="华东") 命名再 df[mask & (df.销售额>5000)]，可读性更好。';

const timed = async (label, fn) => {
  const t0 = performance.now();
  try {
    const out = await fn();
    console.log(`✔ ${label}（${((performance.now() - t0) / 1000).toFixed(1)}s）`);
    return out;
  } catch (err) {
    console.log(`✘ ${label}（${((performance.now() - t0) / 1000).toFixed(1)}s）：${err.message}`);
    return null;
  }
};

if (!isZhihuConfigured()) {
  console.error('未配置 ZHIHU_ACCESS_SECRET（.env），无法自检');
  process.exit(1);
}

console.log('—— 1. 问题下的回答摘要（question_answers，共用问题发现额度）——');
const community = await timed('question_answers', () => questionAnswers(question.url));
if (community) {
  console.log(`   status=${community.status} items=${community.items.length} total=${community.total} cachedAt=${community.cachedAt}ms`);
  community.items.slice(0, 3).forEach((it, i) => console.log(`   ${i + 1}. [${it.contentType}] ${it.url}\n      ${it.summary.slice(0, 90)}…`));
}

console.log('—— 2. 知乎直答做第二裁判（两个模型档位各评审一次）——');
for (const model of models) {
  const res = await timed(`${model}`, () =>
    zhidaChat({
      system: SECOND_JUDGE_SYSTEM,
      user: realQuizSecondJudgePrompt({ stage, question, answer, community }),
      model,
      timeoutMs: 90000
    })
  );
  if (!res) continue;
  console.log(`   原始输出（前 160 字）：${res.content.slice(0, 160).replaceAll('\n', ' ')}`);
  try {
    const out = parseSecondJudge(res.content);
    console.log(`   解析成功：score=${out.score} increment=${String(out.increment || '').slice(0, 60)}`);
  } catch (err) {
    console.log(`   解析失败：${err.message}\n   完整原始输出：${res.content}`);
  }
}

if (FULL) {
  console.log('—— 3. 完整预审 gradeRealAnswer（K=3 + 社区参考 + 边缘时第二裁判）——');
  const out = await timed('gradeRealAnswer', () => gradeRealAnswer(stage, question, answer, { community }));
  if (out) {
    console.log(`   均分 ${out.confidence.mean} ± ${out.confidence.ci}（runs=${out.confidence.runs}，σ=${out.confidence.sigma}，edge=${out.confidence.edge}）`);
    console.log(`   判定 verdict=${out.confidence.verdict} finalScore=${out.confidence.finalScore} disagree=${out.confidence.disagree} kEff=${out.confidence.kEff} sigmaEff=${out.confidence.sigmaEff}`);
    console.log(`   第二裁判：status=${out.secondJudge.status} model=${out.secondJudge.model} score=${out.secondJudge.score} note=${out.secondJudge.note}`);
    console.log(`   社区对照：covered=${JSON.stringify(out.communityDiff.covered)}`);
    console.log(`            missing=${JSON.stringify(out.communityDiff.missing)}`);
    console.log(`            increment=${out.communityDiff.increment}`);
    console.log(`   知识点：${out.topicScores.map((t) => `${t.topic} ${t.score}(σ=${t.sigma})`).join(' / ')}`);
  }
}
