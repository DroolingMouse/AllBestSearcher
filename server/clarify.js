// Clarify 层（GCS 之前的方向澄清层）：对话式方向搜索引擎。
// 职责边界（设计评审定稿）：Clarify 只负责把模糊欲望收敛成候选目标——
// 收敛后的候选目标仍要过 clarity.js 的 gateGoal（D1 硬门），能不能诊断由门决定。
// LLM 在环：每轮基于「用户已选路径 + 兴趣素材包 + 已拒绝项」生成下一层候选分支，
// 候选由服务端按相关性评分（M2 探测 + 可检验产出词），relevance≥阈值 且 concrete 时
// 晋升为「潜在学习目标」提请用户确认。
// 额度防护：会话轮数硬上限 8 + 每用户每日 LLM 调用预算 24（均可环境变量调），防刷爆 API。
import { chatJSON, AIError } from './deepseek.js';
import { personaSystem, clarifyTurnPrompt, subDirectionsPrompt } from './prompts.js';
import { probeText } from './clarity.js';
import { getFingerprint, getInterestMaterial } from './fingerprint.js';
import { getFlag as storeGetFlag, setFlag as storeSetFlag } from './store.js';

const MAX_ROUNDS = () => Number(process.env.CLARIFY_MAX_ROUNDS) || 8;
const DAILY_BUDGET = () => Number(process.env.CLARIFY_DAILY_BUDGET) || 24;
const RELEVANCE_T = () => Number(process.env.CLARIFY_RELEVANCE_T) || 60;
const SESSION_TTL_MS = 60 * 60 * 1000;

const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/* ---------------- 会话态（user_flags 持久化，刷新不丢） ---------------- */
function stateKey(userId) {
  return `clarify:${userId}`;
}

export function clarifyInit(userId, seedGoal) {
  storeSetFlag(userId, stateKey(userId), JSON.stringify({
    seedGoal: str(seedGoal, 300),
    candidates: [],
    path: [],
    rejected: [],
    round: 0,
    promoted: null,
    hadInput: false, // 用户是否已在本次会话中表态（点方向/打字）——晋升的前置条件
    ts: Date.now()
  }));
}

function loadState(userId) {
  let st = null;
  try {
    const raw = storeGetFlag(userId, stateKey(userId));
    if (raw) st = JSON.parse(raw);
  } catch {
    st = null;
  }
  if (!st || Date.now() - Number(st.ts || 0) > SESSION_TTL_MS) return null;
  return st;
}

function saveState(userId, st) {
  st.ts = Date.now();
  storeSetFlag(userId, stateKey(userId), JSON.stringify(st));
}

/* ---------------- 每日额度（防刷爆 API） ---------------- */
function quotaKey(userId) {
  const day = new Date().toISOString().slice(0, 10);
  return `clarify_quota:${userId}:${day}`;
}

function quotaLeft(userId) {
  const used = Number(storeGetFlag(userId, quotaKey(userId)) || 0);
  return Math.max(0, DAILY_BUDGET() - used);
}

function consumeQuota(userId) {
  const key = quotaKey(userId);
  storeSetFlag(userId, key, String(Number(storeGetFlag(userId, key) || 0) + 1));
}

/* ---------------- 兴趣素材块（提示词注入用） ---------------- */
function materialBlock(userId) {
  const mat = getInterestMaterial(userId);
  if (!mat) return { block: '', hasMaterial: false };
  const parts = [];
  if (mat.favTitles?.length) parts.push(`知乎收藏标题：${mat.favTitles.map((t) => `《${t}》`).join('')}`);
  if (mat.favlists?.length) parts.push(`收藏夹：${mat.favlists.join('、')}`);
  if (mat.followees?.length) {
    parts.push(`关注答主：${mat.followees.map((f) => `@${f.name}${f.headline ? `（${f.headline}）` : ''}`).join('、')}`);
  }
  if (mat.domains?.length) parts.push(`兴趣画像：${mat.domains.map((d) => `${d.name}(${d.weight})`).join('、')}`);
  return { block: parts.join('\n'), hasMaterial: parts.length > 0 };
}

/* ---------------- 相关性评分（服务端权威，LLM 不算分） ----------------
   v2（评审 P1-2 修正）：词表只能加分不能封顶——写作/内容运营等领域不在词表里，
   旧的 M2 底分映射会把它们永远压在 40 分以下、无法晋升（词表长尾污染整个分数）。
   新结构：LLM 的 concrete（可直接排课）判定为主信号，结构与产出信号加分。 */
const OUTCOME_WORDS = /做出|完成|独立|通过|考出|上线|发布|拿到|剪出|写出|跑通|学会|掌握|整理|分析|deploy/i;
const QUANT_WORDS = /\d|一周|两周|三|四周|八篇|十|半月|每天|每周|首|份|篇|个作品|张图表/;
function relevanceScore(goalText, concrete) {
  const probe = probeText(goalText);
  let r = concrete ? 55 : 35; // LLM 判定"可直接排课"是主信号
  if (probe.domain !== 'none') r += 10; // 领域词命中只加分不减分（词表可能漏，由 M1 兜底）
  if (OUTCOME_WORDS.test(goalText)) r += 15;
  if (QUANT_WORDS.test(goalText)) r += 15; // 含量化承诺（周期/数量）
  if (goalText.length >= 12) r += 5; // 表述完整度
  return Math.min(100, r);
}

/* ---------------- 每轮推进 ---------------- */
export async function clarifyNext(userId, userInput = '') {
  let st = loadState(userId);
  // 会话不存在（用户从独立澄清页直接进入，没走过向导提交）→ 自动以空目标初始化：
  // 第一轮候选纯靠兴趣素材包生成——这正是"不知道学什么"用户的主场景
  if (!st) {
    clarifyInit(userId, '');
    st = loadState(userId);
  }
  // 记录用户表态（点候选方向或自由输入都算）：晋升只能在表态之后的轮次出现，
  // 避免"一进来还没对话就标 🎯 可定为目标"——收敛要聊出来，不是开局就判定
  if (str(userInput, 400)) st.hadInput = true;

  // 轮数硬上限：不再调 LLM，给兜底候选 + 逃生口
  if (st.round >= MAX_ROUNDS()) {
    return {
      exhausted: true,
      round: st.round,
      reply: '咱们聊了不少轮了！基于你的选择，这几个方向最接近你的感觉——也可以直接在下面输入框手写你的目标。',
      candidates: bestGuessCandidates(st),
      escape: true
    };
  }
  // 每日预算：超限走逃生口，不调 LLM
  if (quotaLeft(userId) <= 0) {
    return {
      quotaExhausted: true,
      round: st.round,
      reply: '今天的方向探索额度用完了，明天再来继续～也可以直接在下面写下你的目标。',
      candidates: bestGuessCandidates(st),
      escape: true
    };
  }
  consumeQuota(userId);

  const { block, hasMaterial } = materialBlock(userId);
  const round = st.round;

  let out;
  try {
    out = await chatJSON({
      system: personaSystem(
        '方向澄清师',
        '帮说不清学习方向的用户对话式收敛候选方向。候选必须逐层更具体，优先从用户素材长出来并引用素材；已拒绝的方向不再出现。只输出 json。'
      ),
      user: clarifyTurnPrompt({
        goal: st.seedGoal,
        materialBlock: block,
        pathChain: st.path,
        rejectedList: st.rejected,
        lastCandidates: st.candidates.map((c) => c.title),
        round,
        maxRounds: MAX_ROUNDS(),
        userInput
      }),
      temperature: 0.7,
      timeoutMs: 45000
    });
  } catch (err) {
    // 失败降级：回退上一轮候选 + 逃生口，不阻塞（评审 §3.4 精神）
    console.warn(`[clarify] 第 ${round + 1} 轮生成失败，回退上轮候选: ${err?.message}`);
    return {
      round,
      reply: '看山这边网络有点抽风……上一轮的候选还在下面，也可以直接写下你的想法。',
      candidates: st.candidates.length ? st.candidates : bestGuessCandidates(st),
      escape: true,
      degraded: true
    };
  }

  // 归一化候选 + 服务端相关性评分（LLM 不算分）
  const rawCandidates = (Array.isArray(out?.candidates) ? out.candidates : [])
    .map((c) => ({
      title: str(c?.title, 24),
      why: str(c?.why, 80),
      goal: str(c?.goal, 60),
      concrete: Boolean(c?.concrete)
    }))
    .filter((c) => c.title && c.goal);
  if (rawCandidates.length === 0) throw new AIError('看山这次没想出合适的候选方向，请再说一句或换个说法');

  const candidates = rawCandidates.map((c) => {
    const relevance = relevanceScore(c.goal, c.concrete);
    // 晋升三条件：用户已表态（聊出来了）+ LLM 判定可直接排课（concrete）+ 服务端结构信号达标（≥60）
    // concrete=false 的候选最高 80 分但不晋升——晋升权在 LLM 的排课判定，分数只做佐证；
    // 用户还没说过话的首轮，分数再高也不晋升（否则澄清层就失去了对话收敛的意义）
    const promoted = st.hadInput && c.concrete && relevance >= RELEVANCE_T();
    return { ...c, relevance, promoted };
  });

  st.candidates = candidates;
  st.round = round + 1;
  // 记录最高晋升候选（轮数耗尽时兜底晋升用）
  const top = [...candidates].sort((a, b) => b.relevance - a.relevance)[0];
  if (top && top.promoted) st.promoted = top;
  saveState(userId, st);

  const reply = str(out?.reply, 400) || '这几个方向里，哪个更接近你的感觉？';
  return {
    reply,
    candidates,
    round: st.round,
    hasMaterial,
    escape: st.round >= MAX_ROUNDS()
  };
}

// 轮数/额度耗尽时的兜底候选：优先已晋升者，否则按相关性排序取前 2
function bestGuessCandidates(st) {
  const promoted = st.promoted ? [st.promoted] : [];
  const rest = [...st.candidates].sort((a, b) => (b.relevance || 0) - (a.relevance || 0)).slice(0, 2);
  const list = [...promoted, ...rest].slice(0, 3);
  return list.length ? list : [{ title: '直接写下你的想法', why: '手动输入', goal: st.seedGoal || '', concrete: false }];
}

/* ---------------- 收敛确认 ---------------- */
// 用户确认候选目标后调用：清会话态（目标将进入 gateGoal 重评与建计划流程）
export function clearClarify(userId) {
  try {
    storeSetFlag(userId, stateKey(userId), '');
  } catch {
    /* 清理失败不影响主流程 */
  }
}

/* ---------------- 混合档诊断：按轮生成下一层细分方向关键词 ----------------
   供诊断流每轮 done 事件随行下发（前端渲染 chips）。失败由调用方静默处理。 */
export async function genSubDirections(userId, goal, lastUser = '', lastReply = '') {
  const { block } = materialBlock(userId);
  const out = await chatJSON({
    system: personaSystem('方向澄清师', '只输出 json。'),
    user: subDirectionsPrompt({ goal, lastUser, lastReply, materialBlock: block }),
    temperature: 0.6,
    timeoutMs: 30000
  });
  return (Array.isArray(out?.subDirections) ? out.subDirections : [])
    .map((s) => str(s, 16))
    .filter(Boolean)
    .slice(0, 3);
}
