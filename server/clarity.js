// GCS 门控核心（方案 B）：对象硬门 + 规划准备度 + M2 短路/降级
// 设计依据：docs/目标清晰度量化与模式门控设计.md v2（评审修订版）与设计评审 PDF 的 P0 修正：
//   - D1（对象具体性）只做硬门，不进加权和（消除三重计数）
//   - D3"不知道水平"是合法取值，只进 Readiness（它本应是诊断的产出，不是前提）
//   - M2 只做"一眼假"短路与矛盾兜底，不进分数
// 档位（硬编码，不依赖阈值）：D1=0 → clarify（澄清层）；D1=1 → mixed（诊断+子方向）；D1=2 → diagnose
//   （Readiness≥55 直接规划，否则开场先问 1~3 个澄清问题——Readiness 不决定"能不能诊断"）
import { chatJSON } from './deepseek.js';
import { clarityScorePrompt } from './prompts.js';

const gateEnabled = () => !['0', 'false', 'off'].includes(String(process.env.CLARITY_GATE ?? '').toLowerCase());
// 内容合规门：医疗/金融/学前教育类目标禁止建档（比赛内容安全要求），关键词快筛 + M1 LLM 双层
const complianceEnabled = () => !['0', 'false', 'off'].includes(String(process.env.GOAL_COMPLIANCE_GATE ?? '').toLowerCase());
const M1_TIMEOUT_MS = () => Number(process.env.CLARITY_M1_TIMEOUT_MS) || 8000;
const READINESS_T = () => Number(process.env.READINESS_T) || 55;

const clampDim = (v) => Math.max(0, Math.min(2, Math.round(Number(v) || 0)));

/* ---------------- 词表（初版；M1 是权威，词表只影响 M2 短路与降级） ---------------- */
const CATEGORY_TERMS = [
  '编程', '程序', '代码', '英语', '外语', '日语', '韩语', '法语', '设计', '绘画', '画画', '插画', '原画',
  '写作', '写作', '文学', '乐器', '吉他', '钢琴', '尤克里里', '健身', '烹饪', '做菜', '烘焙', '投资', '理财',
  '摄影', '摄像', '剪辑', '视频', '数学', '物理', '化学', '历史', '哲学', '心理学', '经济', '金融', '会计',
  '法律', '医学', '营销', '运营', '管理', '演讲', '口才', '主持', '唱歌', '声乐', '跳舞', '舞蹈', '书法',
  '围棋', '象棋', '游泳', '篮球', '足球', '网球', '跑步', '瑜伽', '思维', '沟通', '谈判', '职场', '剪辑师',
  '动画', '音乐', '乐理', '咖啡', '调酒', '茶艺', '木工', '缝纫', '园艺'
];
const OPERABLE_TERMS = [
  'Python', 'python', 'JavaScript', 'javascript', 'Java', 'TypeScript', 'C++', 'C语言', 'Go语言', 'Rust',
  'SQL', 'MySQL', 'Excel', 'Word', 'PPT', 'PowerPoint', 'SolidWorks', 'Photoshop', 'PS', 'Premiere', 'Pr',
  '剪映', '达芬奇', 'DaVinci', 'Figma', 'Sketch', 'Blender', 'CAD', 'Notion', 'Dynamo', 'pandas', 'numpy',
  '数据分析', '自动化办公', '爬虫', '机器学习', '深度学习', '前端', '后端', '全栈', '嵌入式', '雅思', '托福',
  '四六级', '板绘', 'Vlog', 'vlog', '短视频', '自媒体', '公众号', '小红书', '抖音运营', '手冲咖啡', '拿铁拉花',
  '风味品鉴', '盲品', '吐司', '法甜', '调色', '粒子', 'React', 'Vue', 'Docker', 'Linux', 'Git'
];
const HEDGES = [
  '随便', '都行', '不知道', '没想法', '没头绪', '不确定', '大概', '可能', '看看', '了解一下',
  '充实', '提升自己', '迷茫', '纠结', '想学东西', '学点什么', '不知道学什么', '什么水平', '说不上', '糊里糊涂'
];
// 否定线索：命中领域词前后 6 字窗口内出现即视为"该领域被否定"
const NEG_CUES = ['不想', '不考虑', '不学', '没兴趣', '没意思', '无感', '讨厌', '排斥', '放弃', '算了', '别提', '不碰'];
const POST_NEG_RE = /我放弃了|就算了|不学了|没意思|是浮云/;

/* ---------------- 禁建类目词表（内容合规：医疗 / 金融投资 / 学前教育） ----------------
   只收高置信度词，宁缺勿滥防误伤；M1（LLM）负责兜住换说法绕词表的情况 */
const BLOCKED_TERMS = {
  medical: [
    '医学', '医疗', '临床', '护理学', '护士', '执业医师', '药师', '药学', '用药', '处方', '问诊',
    '中医', '针灸', '口腔医学', '牙医', '外科', '内科', '妇产科', '解剖', '药理', '病理', '医学影像',
    '检验医学', '急救', '心肺复苏', '康复治疗', '体检报告', '看病', '就医', '把脉', '中药', '西药'
  ],
  finance: [
    '股票', '炒股', '股市', 'K线', 'k线', '期货', '期权', '外汇', '融资融券', '加密货币', '数字货币',
    '比特币', '炒币', '基金定投', '基金', '理财', '投资策略', '证券', '债券', '涨停', '跌停', '盘面',
    '短线交易', '波段操作', '量化交易', '年化收益', '理财产品', 'P2P', '放贷', '信用卡套现'
  ],
  preschool: [
    '学前教育', '幼儿园', '幼师', '幼教', '早教', '托育', '亲子教育', '亲子课', '蒙台梭利', '蒙特梭利',
    '感统训练', '幼小衔接', '保育员', '儿童教育', '育儿课程'
  ]
};

// 禁建探测：与 probeText 同款否定窗口（"不想学金融"不误拦）
export function probeBlocked(text) {
  const t = String(text || '');
  for (const [category, list] of Object.entries(BLOCKED_TERMS)) {
    for (const term of list) {
      let idx = t.indexOf(term);
      while (idx >= 0) {
        const before = t.slice(Math.max(0, idx - 6), idx);
        const after = t.slice(idx + term.length, idx + term.length + 6);
        const negated = NEG_CUES.some((c) => before.includes(c)) || POST_NEG_RE.test(after);
        if (!negated) return { category, term };
        idx = t.indexOf(term, idx + term.length);
      }
    }
  }
  return null;
}

/* ---------------- M2 规则探测 ---------------- */
export function probeText(text) {
  const t = String(text || '');
  const hits = [];
  const scan = (list, level) => {
    for (const term of list) {
      let idx = t.indexOf(term);
      while (idx >= 0) {
        hits.push({ term, level, idx, end: idx + term.length });
        idx = t.indexOf(term, idx + term.length);
      }
    }
  };
  scan(OPERABLE_TERMS, 'operable');
  scan(CATEGORY_TERMS, 'category');
  // 否定检测：领域词前后各 6 字窗口 + 后置否定模式（评审 §3.4 修订）
  const valid = hits.filter((h) => {
    const before = t.slice(Math.max(0, h.idx - 6), h.idx);
    const after = t.slice(h.end, h.end + 6);
    return !NEG_CUES.some((c) => before.includes(c)) && !POST_NEG_RE.test(after);
  });
  const domain = valid.some((h) => h.level === 'operable')
    ? 'operable'
    : valid.some((h) => h.level === 'category')
      ? 'category'
      : 'none';
  const hedgeCount = HEDGES.reduce((n, h) => n + (t.includes(h) ? 1 : 0), 0);
  // 实义词量：去掉空白/标点后的长度粗估（M2 的 f3 只用于短路收紧，不进分数）
  const contentWords = t.replace(/[\s，。、,.!！?？:：;；"'（）()「」\-\d]/g, '').length;
  return { domain, hedgeCount, contentWords, hits: valid.map((h) => h.term).slice(0, 6) };
}

// 短路判定：无领域词 + 有模糊语 + 文本短（≤30 字，覆盖邀测事故输入的 23 字），才"一眼假"；
// 无领域词的长文本交给 M1 语义判（可能藏有词表没覆盖的领域），不盲目短路
export function isObviousVague(probe) {
  return probe.domain === 'none' && probe.hedgeCount > 0 && probe.contentWords <= 30;
}

/* ---------------- Readiness（仅 D1=2 内部使用，决定诊断前问多少） ---------------- */
function readinessOf(dims) {
  const x = (d) => d / 2;
  const base =
    100 *
    (0.35 * x(dims.D2) + 0.25 * x(dims.D3) + 0.20 * x(dims.D4) + 0.20 * x(dims.D5));
  return Math.round(base);
}

/* ---------------- M1 主入口 ----------------
   返回 { band, d1, dims, readiness?, probe, degraded?, source, evidence? }
   band ∈ { clarify, mixed, diagnose, diagnose-ask }
   - diagnose-ask：仍是诊断（D1=2 即可诊断），只是 Readiness 低于阈值，开场先问 1~3 个澄清问题 */
export async function gateGoal(text, userId = '') {
  const goal = String(text || '').trim();
  if (!gateEnabled()) return { band: 'diagnose', d1: null, passthrough: true, source: 'off' };

  // 内容合规门（关键词快筛）：禁建类目直接拦截，不烧 LLM、不走澄清
  if (complianceEnabled()) {
    const blocked = probeBlocked(goal);
    if (blocked) {
      return { band: 'blocked', category: blocked.category, hit: blocked.term, probe: probeText(goal), source: 'compliance-keyword' };
    }
  }

  // M2 短路：一眼假的输入不烧 LLM
  const probe = probeText(goal);
  if (isObviousVague(probe)) {
    return { band: 'clarify', d1: 0, probe, source: 'm2-shortcut', degraded: false };
  }

  // M1 锚定评分（权威）
  let dims = null;
  let evidence = '';
  let degraded = false;
  try {
    const out = await chatJSON({
      system: '你是学习目标清晰度评估器，只输出 json。',
      user: clarityScorePrompt({ goal }),
      temperature: 0.2,
      timeoutMs: M1_TIMEOUT_MS()
    });
    const src = out && typeof out.dims === 'object' ? out.dims : {};
    dims = {
      D1: clampDim(src.D1),
      D2: clampDim(src.D2),
      D3: clampDim(src.D3),
      D4: clampDim(src.D4),
      D5: clampDim(src.D5)
    };
    evidence = String(out?.evidence || '').slice(0, 80);
    // 内容合规门（LLM 权威层）：换说法绕过词表的禁建类目在这里接住
    if (complianceEnabled() && out?.blocked === true) {
      const category = ['medical', 'finance', 'preschool'].includes(out.category) ? out.category : 'other';
      return { band: 'blocked', category, dims, probe, source: 'm1-compliance', degraded, evidence };
    }
  } catch (err) {
    // 降级（评审 §3.4）：M1 不可用时按 M2 信号保守分档并如实标记 degraded
    degraded = true;
    const d1 = probe.domain === 'operable' ? 2 : probe.domain === 'category' ? 1 : 0;
    dims = { D1: d1, D2: 1, D3: 1, D4: 1, D5: 1 };
    console.warn(`[clarity] M1 评估失败，降级为 M2 保守分档（D1=${d1}）: ${err?.message}`);
    const band = d1 === 0 ? 'clarify' : 'mixed';
    return { band, d1, dims, probe, degraded: true, source: 'm2-fallback', evidence: '' };
  }

  const d1 = dims.D1;
  if (d1 === 0) {
    return { band: 'clarify', d1, dims, probe, source: 'm1', degraded, evidence };
  }
  if (d1 === 1) {
    return { band: 'mixed', d1, dims, probe, source: 'm1', degraded, evidence };
  }
  const readiness = readinessOf(dims);
  const band = readiness >= READINESS_T() ? 'diagnose' : 'diagnose-ask';
  return { band, d1, dims, readiness, probe, source: 'm1', degraded, evidence };
}
