// 全部 API 路由：注册登录 → 多计划管理 → 澄清诊断 → 路径规划 → 学习辅助 → 测验 → 复盘 → 动态调整
// 存储为 SQLite（每用户多计划）；诊断/测验聊天/规划/调整支持 SSE 流式输出
import crypto from 'node:crypto';
import { Router } from 'express';
import { AIError, chatJSON, chatText, chatStream, splitStreamOutput, parseJsonLoose } from './deepseek.js';
import {
  sessionFromRow,
  getPlanRow,
  getLatestPlanRow,
  listPlanRows,
  createPlan as dbCreatePlan,
  savePlan as dbSavePlan,
  deletePlanRow as dbDeletePlan,
  countPlans,
  getFlag as dbGetFlag,
  setFlag as dbSetFlag,
  setUserOpenId as dbSetUserOpenId,
  setUserAvatar as dbSetUserAvatar,
  listUsersByOpenId as dbListUsersByOpenId,
  getFlagByKey as dbGetFlagByKey,
  listAlbumPhotos,
  insertAlbumPhoto,
  deleteAlbumPhoto as dbDeleteAlbumPhoto
} from './store.js';
import {
  AuthError,
  createUser,
  extractToken,
  findUserByUsername,
  findUserByIdentity,
  bindZhihuIdentity,
  upgradeGuestToReal,
  issueToken,
  publicUser,
  resolveToken,
  revokeToken,
  findUserById,
  verifyPassword
} from './auth.js';
import {
  APP_NAME,
  personaSystem,
  diagnosisGreetingPrompt,
  diagnosisTurnPrompt,
  diagnosisTurnStreamPrompt,
  forceDiagnosisPrompt,
  gapDetectPrompt,
  gradePrompt,
  organizeNotesPrompt,
  planAdjustPrompt,
  planAdjustStreamPrompt,
  planGeneratePrompt,
  planGenerateStreamPrompt,
  quizChatTurnPrompt,
  quizChatTurnStreamPrompt,
  quizQuestionsPrompt,
  swapQuestionsPrompt,
  quizRecommendConfigPrompt,
  mapRoutePrompt,
  reviewPrompt,
  tutorTaskPrompt,
  suggestTopicsPrompt,
  tutorSearchQueriesPrompt,
  fingerprintFromManualPrompt,
  fingerprintFromRawPrompt,
  formatExperiences
} from './prompts.js';
import { REGION_CITIES, REGIONS } from './geo.js';
import { zhihuQuota, isZhihuConfigured, questionAnswers, zhihuSearch } from './zhihu.js';
import { fetchStageResources, enrichPlanResources } from './stage-search.js';
import { findStageQuestions, gradeRealAnswer } from './realquiz.js';
import { RUBRIC_VERSION, evidenceTopics } from './realquiz-scoring.js';
import { inspireDirections } from './inspire.js';
import { buildTravelGuide } from './travel.js';
import {
  getFingerprint,
  fingerprintTerrainHint,
  normalizeFingerprint,
  saveUserFingerprint,
  removeFingerprint,
  extractInterestMaterial,
  saveInterestMaterial
} from './fingerprint.js';
import {
  isOAuthConfigured,
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchUserFingerprintRaw,
  fetchOAuthUserProfile,
  oauthCookieHeader,
  readOAuthCookieSubject,
  newLoginNonceSubject,
  oauthRedirectOrigin,
  OAuthNotConfiguredError
} from './zhihu-oauth.js';
import { gateGoal } from './clarity.js';
import { clarifyInit, clarifyNext, clearClarify, genSubDirections } from './clarify.js';
import { ensureSamplePlan } from './sample-plan.js';
import { subDirectionsPrompt } from './prompts.js';
import { aiBudgetCheck, isLoginLocked, recordLoginFail, limit, guestBudgetSnapshot } from './rate-limit.js';

// 会触发 LLM 调用的路由清单：统一纳入「每用户每分钟限速 + 每日预算」防护，
// 防止公网环境下 DeepSeek 余额被刷爆（Clarify 的 24 次/日独立预算在此之上叠加生效）。
const AI_PATHS = new Set([
  '/plans', '/plans/gate',
  '/clarify/next',
  '/diagnosis/message', '/diagnosis/message/stream', '/diagnosis/finish',
  '/plan/generate', '/plan/generate/stream',
  '/plan/adjust', '/plan/adjust/stream',
  '/quiz/start', '/quiz/submit', '/quiz/chat', '/quiz/chat/stream',
  '/quiz/real/grade', '/quiz/swap', '/quiz/recommend-config',
  '/review',
  '/notes/organize', '/notes/gaps',
  '/tutor/ask/stream',
  '/plan/route', '/plan/travel',
  '/inspire',
  // 间接消耗外部额度的端点一并纳入（知乎搜索额度 / 指纹归纳 LLM），游客紧预算同样生效
  '/zhihu/related', '/plan/map-station',
  '/me/fingerprint'
]);

const router = Router();

/* ---------------- 免登录体验（游客模式） ----------------
   评委/路演场景不该被"注册"挡住：一次点击即建一个隔离的游客账号并注入示例计划。
   - 数据隔离：每个游客是独立 user + 独立 plan，互相改不坏（比共享 demo 账号安全）；
   - 配额隔离：游客走更紧的 AI 预算，避免刷爆 DeepSeek 余额；
   - 可升级：游客用知乎登录后原地升级为正式账号（user id 不变、数据全保留），见 oauth 登录流 / login-exchange；
   - 可清理：用户名统一 guest_ 前缀，按前缀即可批量清理（见 README）。 */
const GUEST_PREFIX = 'guest_';
const isGuestUser = (user) => String(user?.username || '').startsWith(GUEST_PREFIX);

// 游客专用 AI 预算：比正式账号更紧（正式账号 AI_DAILY_BUDGET 默认 300）
function guestAiBudget(userId) {
  const perMin = limit(`gai:m:${userId}`, Number(process.env.GUEST_AI_PER_MIN) || 6, 60 * 1000);
  if (!perMin.allowed) return { allowed: false, retryAfterSec: perMin.retryAfterSec, reason: 'fast' };
  const dayMs = 24 * 60 * 60 * 1000;
  const daily = limit(
    `gai:d:${userId}:${Math.floor(Date.now() / dayMs)}`,
    Number(process.env.GUEST_AI_DAILY) || 40,
    dayMs
  );
  if (!daily.allowed) return { allowed: false, retryAfterSec: daily.retryAfterSec, reason: 'daily' };
  return { allowed: true, retryAfterSec: 0 };
}

/* ---------------- 鉴权与活动计划解析 ---------------- */

const PUBLIC_PATHS = new Set(['/auth/register', '/auth/login', '/auth/guest']);
// OAuth 回调是知乎服务器 → 浏览器 → 本服务的重定向，不带 Bearer 头：
// 放行到回调路由，身份由路由内通过 state 签名 cookie 反查。
// 两个路径等价（共享同一 handler）：/zhihu/oauth/callback 是本应用规范路径，
// /auth/callback 是官方文档建议路径的别名——开放平台登记的是哪个都接得住。
// authorize / status / login-exchange 是「知乎账号登录」的公开入口（登录页未持有 Bearer 时使用）
const OAUTH_PUBLIC_PATHS = new Set([
  '/zhihu/oauth/callback',
  '/auth/callback',
  '/zhihu/oauth/authorize',
  '/zhihu/oauth/status',
  '/zhihu/oauth/login-exchange'
]);

router.use((req, res, next) => {
  // ① 公开接口 IP 级限流（放在最前：未登录也要按 IP 限）——注册防灌号 / 登录防爆破
  if (req.path === '/auth/register') {
    const r = limit(`reg:${req.ip}`, Number(process.env.REGISTER_PER_HOUR) || 20, 3600 * 1000);
    if (!r.allowed) {
      return res.status(429).json({ error: `注册过于频繁，请约 ${Math.max(1, Math.ceil(r.retryAfterSec / 60))} 分钟后再试` });
    }
  }
  // 免登录体验入口：同样按 IP 限（防脚本批量造游客），并留一个全局每日上限保护数据库体积
  if (req.path === '/auth/guest') {
    const perIp = limit(`guest:${req.ip}`, Number(process.env.GUEST_PER_HOUR) || 30, 3600 * 1000);
    if (!perIp.allowed) {
      return res.status(429).json({ error: `体验名额有点挤，请约 ${Math.max(1, Math.ceil(perIp.retryAfterSec / 60))} 分钟后再试，或直接用知乎/账号登录` });
    }
    const global = limit('guest:all', Number(process.env.GUEST_DAILY_MAX) || 800, 24 * 3600 * 1000);
    if (!global.allowed) {
      return res.status(429).json({ error: '今日免登录体验名额已用完，请用知乎账号登录或注册（同样自带完整示例计划）' });
    }
  }
  if (req.path === '/auth/login') {
    const lock = isLoginLocked(req.ip, String(req.body?.username || ''));
    if (lock.locked) {
      return res.status(429).json({ error: `尝试次数过多，该账号已临时锁定，请约 ${Math.max(1, Math.ceil(lock.retryAfterSec / 60))} 分钟后再试` });
    }
    const r = limit(`login:${req.ip}`, 30, 10 * 60 * 1000);
    if (!r.allowed) {
      return res.status(429).json({ error: '登录请求过于频繁，请稍后再试' });
    }
  }
  // ② 已登录用户的全局 AI 调用防护（突发限速 + 每日预算）：公网部署下防 DeepSeek 余额被刷爆
  const user = resolveToken(extractToken(req));
  if (user && AI_PATHS.has(req.path)) {
    const guest = isGuestUser(user);
    const budget = guest ? guestAiBudget(user.id) : aiBudgetCheck(user.id);
    if (!budget.allowed) {
      const msg = budget.reason === 'fast'
        ? '操作太快啦，休息几秒再试'
        : guest
          ? '体验模式的 AI 次数用完了，注册一个账号就能继续（数据各自独立）'
          : '今天的体验额度已用完，明天再来继续（新建计划不受影响）';
      return res.status(429).json({ error: msg });
    }
  }
  if (PUBLIC_PATHS.has(req.path)) return next();
  // OAuth 公开路由（登录页知乎登录 / 回调 / 状态查询）允许未登录访问
  if (!user && !OAUTH_PUBLIC_PATHS.has(req.path)) {
    return res.status(401).json({ error: '未登录或登录已过期，请重新登录' });
  }
  req.user = user;
  req.token = extractToken(req);
  // 活动计划：优先 X-Plan-Id 头，无效则回退到最近更新的计划
  const headerId = req.get('x-plan-id');
  let row = user && headerId ? getPlanRow(req.user.id, headerId) : null;
  if (!row && user) row = getLatestPlanRow(req.user.id);
  req.planRow = row || null;
  req.session = row ? sessionFromRow(row) : null;
  next();
});

/* ---------------- 工具函数 ---------------- */

const now = () => new Date().toISOString();

function addDays(dateStr, days) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function clampPct(v) {
  const n = Math.round(Number(v) || 0);
  return Math.min(100, Math.max(0, n));
}

// 保存当前活动计划（updated_at 自动刷新）
function save(req) {
  dbSavePlan(req.session);
}

// 按阶段周数顺序推算日历日程（从今天开始）
function computeSchedule(plan) {
  let cursor = new Date().toISOString().slice(0, 10);
  for (const stage of plan.stages) {
    const weeks = Math.max(1, Math.min(8, Number(stage.weeks) || 1));
    stage.weeks = weeks;
    stage.start = cursor;
    stage.end = addDays(cursor, weeks * 7 - 1);
    cursor = addDays(stage.end, 1);
  }
}

// 知识点名称 → topic 对象（宽松匹配：精确 / 互相包含）
function matchTopic(stage, name) {
  if (!name) return null;
  const norm = (s) => String(s).trim().toLowerCase().replace(/\s+/g, '');
  const target = norm(name);
  return (
    stage.topics.find((t) => norm(t.name) === target) ||
    stage.topics.find((t) => norm(t.name).includes(target) || target.includes(norm(t.name))) ||
    null
  );
}

function getStage(session, stageId) {
  return session.plan?.stages.find((s) => s.id === stageId) || null;
}

function requirePlan(session) {
  if (!session || session.status !== 'planned' || !session.plan) {
    throw new AIError('该计划还没有生成学习路径，请先完成诊断与规划');
  }
  return session.plan;
}

// 评分 v2 使用知识点自身的证据和波动；出题式、聊天式及旧格式沿用原有权重。
const MASTERY_BASE_SIGMA = 5;
const MASTERY_BASE_WEIGHT = 0.65;
const MASTERY_PRIOR_PRECISION = (3 / MASTERY_BASE_SIGMA ** 2) * ((1 - MASTERY_BASE_WEIGHT) / MASTERY_BASE_WEIGHT);

function masteryWeight(sigma, k) {
  const s = Math.max(Number(sigma) || MASTERY_BASE_SIGMA, 1);
  const precision = Math.max(1, Number(k) || 1) / s ** 2;
  const w = precision / (precision + MASTERY_PRIOR_PRECISION);
  // 权重先取两位小数再参与计算：落库的 weight 与实际生效的完全一致
  return Math.round(Math.min(0.85, Math.max(0.1, w)) * 100) / 100;
}

function writeBackMastery(stage, topicScores, confidence, gradeVersion) {
  const isV2 = gradeVersion === RUBRIC_VERSION;
  if (confidence && confidence.reliable === false) {
    return { applied: false, reason: isV2 ? 'pending_review' : 'unreliable', topics: [] };
  }
  const updated = [];
  for (const ts of topicScores || []) {
    const topic = isV2
      ? stage.topics.find((t) => ts.topicId && t.id === ts.topicId)
      : matchTopic(stage, ts.topic);
    if (!topic) continue;
    const score = clampPct(ts.score);
    // 知识点自身的评审次数 ≥2 时用它的 σ，否则退回整体有效噪声
    const sigma = confidence ? ts.sigma ?? confidence.sigmaEff ?? MASTERY_BASE_SIGMA : null;
    const weight = isV2 ? Math.min(0.45, masteryWeight(sigma, ts.k))
      : confidence ? masteryWeight(sigma, confidence.kEff) : MASTERY_BASE_WEIGHT;
    const before = clampPct(topic.mastery);
    topic.mastery = clampPct(before * (1 - weight) + score * weight);
    updated.push({ ...(isV2 ? { topicId: topic.id } : {}), name: topic.name, score, sigma, weight, before, after: topic.mastery });
  }
  // 如实上报：一条都没匹配上（如模型漏输出 topicScores）绝不能谎报 applied:true——
  // 那会让前端显示「已回写」而热力图全灰（邀测 s1 事故的根因）
  if (updated.length === 0) {
    return { applied: false, reason: isV2 ? 'insufficient_evidence' : 'no_topic_scores', topics: [] };
  }
  return { applied: true, reason: '', topics: updated };
}

function latestGradedQuiz(session, stageId) {
  return [...session.quizzes]
    .reverse()
    .find((q) => q.stageId === stageId && q.status === 'graded' && q.result);
}

// 对外输出前隐藏出题参考答案
function sanitizeSession(session) {
  if (!session) return null;
  const clone = JSON.parse(JSON.stringify(session));
  for (const quiz of clone.quizzes || []) {
    if (quiz.status !== 'graded') {
      for (const q of quiz.questions || []) delete q.reference;
      // 以答代考：该问题下的社区回答摘要是评分参考，评完才下发（交卷前只留状态与条数）
      if (quiz.mode === 'real' && quiz.community) {
        quiz.community = { status: quiz.community.status, items: [], total: quiz.community.total ?? 0 };
      }
    }
  }
  return clone;
}

function addExperiences(session, lessons, type, source) {
  for (const l of lessons || []) {
    if (!l?.title) continue;
    session.experiences.push({
      id: `exp${Date.now()}${session.experiences.length}`,
      type,
      title: String(l.title).slice(0, 60),
      detail: String(l.detail || '').slice(0, 300),
      source,
      at: now()
    });
  }
}

/* Markdown 存储消毒：中和原生 HTML 的注入风险（XSS），不影响 Markdown 语法本身。
   渲染端另有 DOMPurify 二次净化，双保险。
   防注入说明：本服务为 SQLite 参数化查询 + 限长 + 类型校验，无 SQL 注入面；
   文件路径仅由服务端生成的 ID 拼接，无路径注入。 */
const DANGEROUS_TAGS = /<\s*\/?\s*(script|iframe|object|embed|style|link|meta|base|form|svg|math|frame|frameset|applet)\b[\s\S]*?>/gi;
const EVENT_ATTRS = /\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URLS = /(href|src|action|background)\s*=\s*("\s*(javascript|vbscript)\s*:[^"]*"|'\s*(javascript|vbscript)\s*:[^']*'|(javascript|vbscript)\s*:[^\s>]*)/gi;
const MD_JS_URLS = /(\]\(|src=|url\()\s*(javascript|vbscript|data)\s*:\s*(?!image\/)/gi;

function sanitizeMarkdown(input) {
  let s = String(input ?? '');
  for (let i = 0; i < 3; i += 1) {
    const before = s;
    s = s.replace(DANGEROUS_TAGS, '').replace(EVENT_ATTRS, '').replace(JS_URLS, ' href="blocked"').replace(MD_JS_URLS, '$1blocked:');
    if (s === before) break;
  }
  return s;
}

/* SSE 工具：POST + chunked data: 行，前端用 fetch reader 消费 */
function sseInit(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
}

function sseSend(res, obj) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  } catch {
    /* 客户端已断开 */
  }
}

// SSE 看门狗（评审 P2：任何超时都发 error 并解锁输入框，杜绝"4 分钟卡死"）：
// 首个 delta 超 25s 未到、或任意 15s 无新 delta → 发 error 事件并结束响应。
// 前端 diagnosis/quiz/stages 等页面的 error 分支已会解锁输入框并提示重试。
// 超时可用 WATCHDOG_FIRST_MS / WATCHDOG_IDLE_MS 覆盖（测试用）。
function attachWatchdog(res, { firstMs, idleMs } = {}) {
  const first = Number(process.env.WATCHDOG_FIRST_MS) || firstMs || 25000;
  const idle = Number(process.env.WATCHDOG_IDLE_MS) || idleMs || 15000;
  let gotFirst = false;
  let last = Date.now();
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(timer);
      return;
    }
    const span = gotFirst ? idle : first;
    if (Date.now() - last > span) {
      clearInterval(timer);
      console.warn('[watchdog] SSE 响应超时，发送 error 并结束');
      sseSend(res, { type: 'error', message: '看山走神了，响应超时，请重试' });
      try {
        res.end();
      } catch {
        /* 已断开 */
      }
    }
  }, 1000);
  return {
    tick() {
      gotFirst = true;
      last = Date.now();
    }
  };
}

// 去掉流式文本末尾可能出现的不完整标记（如 "@@PL"），避免展示杂字符
function stripTrailingMarker(text, marker) {
  for (let i = Math.min(text.length, marker.length - 1); i >= 1; i -= 1) {
    if (text.endsWith(marker.slice(0, i))) return text.slice(0, -i);
  }
  return text;
}

function safeParseMeta(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    try {
      return parseJsonLoose(raw);
    } catch {
      return null;
    }
  }
}

/* ---------------- 注册 / 登录 / 登出 ---------------- */

const USERNAME_RE = /^[\u4e00-\u9fa5A-Za-z0-9_]{2,20}$/;

router.post('/auth/register', (req, res) => {
  const { username, password, nickname } = req.body || {};
  const name = String(username || '').trim();
  if (!USERNAME_RE.test(name)) {
    throw new AuthError('用户名需为 2~20 位中文、字母、数字或下划线');
  }
  const pwd = String(password || '');
  if (pwd.length < 6 || pwd.length > 64) {
    throw new AuthError('密码长度需为 6~64 位');
  }
  if (findUserByUsername(name)) {
    throw new AuthError('该用户名已被注册，请换一个或直接登录');
  }
  const user = createUser({ username: name, password: pwd, nickname });
  ensureSamplePlan(user.id); // 注册即注入示例计划，评委/新用户登录就能看到完整流程效果
  const token = issueToken(user.id);
  res.json({ token, user: publicUser(user) });
});

// 免登录体验：即时创建一个隔离的游客账号（随机用户名 + 随机密码）并注入示例计划。
// 刻意不复用 demo 账号：共享账号会被上一位评委的编辑污染，游客各自独立才"打开即成品"。
router.post('/auth/guest', (req, res) => {
  const username = `${GUEST_PREFIX}${crypto.randomBytes(4).toString('hex')}`;
  const user = createUser({
    username,
    password: crypto.randomBytes(24).toString('hex'),
    nickname: '体验用户'
  });
  ensureSamplePlan(user.id);
  // 游客跳过六步新手指南：评委/路演的第一诉求是「最快看到成品」，引导可在「我的」页回看
  dbSetFlag(user.id, 'onboarded', '1');
  const token = issueToken(user.id);
  console.log(`[guest] 新建免登录体验账号 ${username}`);
  res.json({
    token,
    user: publicUser(user),
    guest: true,
    note: '体验账号的数据独立保存；绑定知乎账号或注册正式账号后可长期使用'
  });
});

router.post('/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = findUserByUsername(String(username || ''));
  const pwd = String(password || '');
  if (!user || !verifyPassword(pwd, user.salt, user.hash)) {
    recordLoginFail(req.ip, String(username || '')); // 登录失败锁定（防爆破）：同 IP+账号短窗口内多次失败将临时锁定
    throw new AuthError('用户名或密码错误');
  }
  const token = issueToken(user.id);
  res.json({ token, user: publicUser(user) });
});

router.post('/auth/logout', (req, res) => {
  revokeToken(req.token);
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  res.json({ user: publicUser(req.user) });
});

// 游客 AI 体验额度查询（只读现有计数桶，不消耗额度）：体验横幅 / 悬浮球展示剩余次数用
router.get('/auth/guest-budget', (req, res) => {
  if (!isGuestUser(req.user)) return res.json({ guest: false });
  res.json({ guest: true, ...guestBudgetSnapshot(req.user.id) });
});

/* ---------------- 计划列表 / 状态 ---------------- */

function planMeta(row) {
  let goalText = '';
  try {
    goalText = JSON.parse(row.goal_json || '{}')?.text || '';
  } catch {
    /* 忽略 */
  }
  return {
    id: row.id,
    title: row.title || goalText.slice(0, 24) || '未命名计划',
    goalText,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

router.get('/state', (req, res) => {
  // 示例计划：新账号（含知乎登录自动建号）首次进入时注入一份内容齐全的示例，评委登录即见完整效果
  const sampleSession = ensureSamplePlan(req.user.id);
  if (sampleSession && !req.session) {
    const row = getLatestPlanRow(req.user.id);
    req.planRow = row;
    req.session = sessionFromRow(row);
  }
  const plans = listPlanRows(req.user.id).map(planMeta);
  const user = { ...publicUser(req.user), onboarded: dbGetFlag(req.user.id, 'onboarded') === '1' };
  // 知识指纹（可选，无指纹为 null）与其地貌映射：P1-3 地图初始地貌 / P1-2 诊断注入共用同一份
  const fingerprint = getFingerprint(req.user.id);
  res.json({
    user,
    plans,
    session: sanitizeSession(req.session),
    fingerprint,
    fingerprintTerrain: fingerprintTerrainHint(fingerprint),
    oauth: { configured: isOAuthConfigured() }
  });
});

// 新手指南：标记当前账号已看过（首次注册 / 登录后自动展示，之后可在「我的」页回看）
router.post('/me/onboarding', (req, res) => {
  dbSetFlag(req.user.id, 'onboarded', '1');
  res.json({ ok: true });
});

// 禁建类目的用户文案（内容合规门）：按 category 区分，看山语气
const BLOCKED_MESSAGES = {
  medical: '医学健康领域的专业内容涉及诊疗与用药安全，看山暂时不能帮你规划这类学习路径，换个方向我们再出发～',
  finance: '金融投资类目标涉及资金与合规风险，看山暂时不能帮你规划，想学财务、数据分析这些技能可以换个方向～',
  preschool: '学前教育涉及低龄儿童的成长与安全，看山暂时不能帮你规划这类内容，换个方向我们再出发～',
  other: '这个方向暂不支持建档，换个学习目标我们再出发～'
};
const blockedMessage = (category) => BLOCKED_MESSAGES[category] || BLOCKED_MESSAGES.other;

// 创建新计划（生成诊断开场白）
router.post('/plans', async (req, res, next) => {
  try {
    const { goal, levelDesc, dailyHours, totalWeeks } = req.body || {};
    if (!goal || !String(goal).trim()) throw new AIError('请填写学习目标');
    // GCS 门控（方案 B）：D1=0 → 进 Clarify 层（不建计划）；mixed/diagnose → 照常建计划并附加 band 规则
    const gate = await gateGoal(String(goal).trim(), req.user.id);
    if (gate.band === 'clarify') {
      clarifyInit(req.user.id, String(goal).trim());
      console.warn(`[clarity] 目标过模糊（D1=0，source=${gate.source}），转入方向澄清层`);
      return res.json({ band: 'clarify', message: '方向有点模糊，先和看山把它聊清楚' });
    }
    // 内容合规门：禁建类目（医疗/金融/学前教育）一律不建档
    if (gate.band === 'blocked') {
      console.warn(`[compliance] 禁建类目目标被拦截（category=${gate.category}，source=${gate.source}）`);
      return res.json({ band: 'blocked', message: blockedMessage(gate.category) });
    }
    const session = {
      id: `p${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
      userId: req.user.id,
      status: 'diagnosing',
      goal: {
        text: String(goal).trim().slice(0, 300),
        levelDesc: String(levelDesc || '').trim().slice(0, 300),
        dailyHours: Math.min(12, Math.max(0.5, Number(dailyHours) || 2)),
        totalWeeks: Math.min(52, Math.max(1, Math.round(Number(totalWeeks) || 4))),
        // 门控附加（方案 B）：混合档记档位，诊断档按 Readiness 决定开场是否先问澄清问题
        band: gate.band === 'diagnose-ask' ? 'diagnose' : gate.band,
        askFirst: gate.band === 'diagnose-ask'
      },
      diagnosisChat: [],
      diagnosis: null,
      plan: null,
      notes: {},
      quizzes: [],
      reviews: [],
      experiences: [],
      createdAt: now(),
      updatedAt: now()
    };
    // 混合档（D1=1）：生成 2~3 个候选子方向，诊断对话中按轮下发给用户聚焦（失败静默）
    if (gate.band === 'mixed') {
      try {
        session.goal.subDirections = await genSubDirections(req.user.id, session.goal.text);
      } catch (err) {
        console.warn(`[clarity] 子方向生成失败（不影响建计划）: ${err?.message}`);
      }
    }
    const greeting = await chatText({
      system: diagnosisTurnGreetingSystem(),
      // 指纹注入（P1-2）：开场白从冷启动闲聊变为「带证据的试探」；无指纹时与原行为完全一致
      messages: [{ role: 'user', content: diagnosisGreetingPrompt(session.goal, getFingerprint(req.user.id), { askFirst: session.goal.askFirst }) }],
      temperature: 1.1,
      maxTokens: 300
    });
    session.diagnosisChat.push({ role: 'assistant', content: greeting.trim(), ts: now() });
    dbCreatePlan(session);
    clearClarify(req.user.id); // 计划已建，澄清会话完成使命
    res.json({
      band: session.goal.band,
      session: sanitizeSession(session),
      plans: listPlanRows(req.user.id).map(planMeta)
    });
  } catch (err) {
    next(err);
  }
});

router.get('/plans', (req, res) => {
  res.json({ plans: listPlanRows(req.user.id).map(planMeta) });
});

// GCS 门控探测（不建计划）：新建计划向导 Step 1「下一步」调用，判断方向是否需要进入 Clarify 层
router.post('/plans/gate', async (req, res, next) => {
  try {
    const goal = String(req.body?.goal || '').trim();
    if (!goal) throw new AIError('请填写学习目标');
    const gate = await gateGoal(goal, req.user.id);
    if (gate.band === 'clarify') clarifyInit(req.user.id, goal); // 向导内嵌澄清的会话初始化
    res.json({
      band: gate.band,
      d1: gate.d1,
      readiness: gate.readiness ?? null,
      degraded: Boolean(gate.degraded),
      // 禁建类目透传类别与文案，前端 Step1 即时拦截
      category: gate.category ?? null,
      message: gate.band === 'blocked' ? blockedMessage(gate.category) : undefined
    });
  } catch (err) {
    next(err);
  }
});

// Clarify 层逐轮推进（对话式方向搜索）：输入可以是点选的候选或自然语言修正
router.post('/clarify/next', async (req, res, next) => {
  try {
    const input = String(req.body?.input || '').slice(0, 300);
    const out = await clarifyNext(req.user.id, input);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

router.delete('/plans/:planId', (req, res) => {
  dbDeletePlan(req.user.id, req.params.planId);
  res.json({ ok: true, remaining: countPlans(req.user.id) });
});

// 删除当前活动计划（保留兼容旧前端语义）
router.post('/session/reset', (req, res) => {
  if (req.session) dbDeletePlan(req.user.id, req.session.id);
  res.json({ ok: true });
});

function diagnosisTurnGreetingSystem() {
  return personaSystem('学习诊断师', '通过日常生活语境下的自然聊天判断用户知识水平，不出题、不居高临下，语气轻松友好，回复用中文。');
}

/* ---------------- 澄清与微诊断 ---------------- */

router.post('/diagnosis/message', async (req, res, next) => {
  try {
    const session = req.session;
    if (!session || session.status !== 'diagnosing') throw new AIError('当前计划不在诊断阶段');
    const text = String(req.body?.text || '').trim();
    if (!text) throw new AIError('消息不能为空');

    session.diagnosisChat.push({ role: 'user', content: text.slice(0, 1000), ts: now() });
    const out = await chatJSON({
      system: personaSystem('学习诊断师', '通过日常生活语境下的自然聊天判断用户水平。只输出 json。'),
      user: diagnosisTurnPrompt({ goal: session.goal, history: session.diagnosisChat, fingerprint: getFingerprint(req.user.id) }),
      temperature: 1.0,
      timeoutMs: 120000
    });

    const reply = String(out.reply || '嗯嗯，好的。').slice(0, 800);
    session.diagnosisChat.push({ role: 'assistant', content: reply, ts: now() });

    let done = false;
    if (out.action === 'done' && out.diagnosis) {
      session.diagnosis = normalizeDiagnosis(out.diagnosis);
      session.status = 'diagnosed';
      done = true;
    }
    save(req);
    res.json({ reply, done, diagnosis: session.diagnosis });
  } catch (err) {
    next(err);
  }
});

// 流式诊断聊天：回复逐字推送，元数据判定继续/结束
router.post('/diagnosis/message/stream', async (req, res, next) => {
  sseInit(res);
  const send = (obj) => sseSend(res, obj);
  const wd = attachWatchdog(res);
  try {
    const session = req.session;
    if (!session || session.status !== 'diagnosing') throw new AIError('当前计划不在诊断阶段');
    const text = String(req.body?.text || '').trim();
    if (!text) throw new AIError('消息不能为空');

    session.diagnosisChat.push({ role: 'user', content: text.slice(0, 1000), ts: now() });
    send({ type: 'start' });

    let full = '';
    let streamErr = null;
    try {
      full = await chatStream({
        system: diagnosisTurnGreetingSystem(),
        // 指纹注入 + 轮次硬上限（P1-2）：第 6 轮必须 done、第 4 轮起自判饱和；@@META@@ 协议不变
        user: diagnosisTurnStreamPrompt({ goal: session.goal, history: session.diagnosisChat, fingerprint: getFingerprint(req.user.id) }),
        temperature: 1.0,
        timeoutMs: 120000,
        onText: (t) => {
          full = t;
          wd.tick();
          send({ type: 'delta', text: stripTrailingMarker(splitStreamOutput(t, '@@META@@').text, '@@META@@') });
        }
      });
    } catch (err) {
      streamErr = err;
    }

    const { raw } = splitStreamOutput(full, '@@META@@');
    const meta = safeParseMeta(raw);
    const reply = (splitStreamOutput(full, '@@META@@').text || '嗯嗯，好的。').slice(0, 800);
    session.diagnosisChat.push({ role: 'assistant', content: reply, ts: now() });

    let done = false;
    if (meta?.action === 'done' && meta.diagnosis) {
      session.diagnosis = normalizeDiagnosis(meta.diagnosis);
      session.status = 'diagnosed';
      done = true;
    } else if (meta?.action !== 'continue') {
      // 元数据缺失/解析失败：回退一次非流式判定
      const out = await chatJSON({
        system: personaSystem('学习诊断师', '只输出 json。'),
        user: diagnosisTurnPrompt({ goal: session.goal, history: session.diagnosisChat, fingerprint: getFingerprint(req.user.id) }),
        temperature: 0.3,
        timeoutMs: 120000
      });
      if (out.action === 'done' && out.diagnosis) {
        session.diagnosis = normalizeDiagnosis(out.diagnosis);
        session.status = 'diagnosed';
        done = true;
      }
    }
    save(req);
    send({ type: 'done', reply, done, diagnosis: session.diagnosis });
    // 混合档（D1=1 类别级目标）：按轮生成下一层细分方向关键词随行下发（前端渲染 chips）
    if (session.goal.band === 'mixed') {
      try {
        const lastUser = [...session.diagnosisChat].reverse().find((m) => m.role === 'user')?.content || '';
        const subs = await genSubDirections(req.user.id, session.goal.text, lastUser, reply);
        if (subs.length) send({ type: 'subdirections', items: subs });
      } catch (err) {
        console.warn(`[clarity] 子方向生成失败（不影响诊断）: ${err?.message}`);
      }
    }
    res.end();
  } catch (err) {
    send({ type: 'error', message: err?.message || 'AI 请求失败' });
    res.end();
  }
});

// 用户不想聊时强制结束诊断
router.post('/diagnosis/finish', async (req, res, next) => {
  try {
    const session = req.session;
    if (!session || session.status === 'planned') throw new AIError('当前状态无法结束诊断');
    const userTurns = session.diagnosisChat.filter((m) => m.role === 'user').length;
    if (userTurns === 0) throw new AIError('至少先回复一句聊天，AI 才能做出判断');

    const out = await chatJSON({
      system: personaSystem('学习诊断师', '根据聊天记录判断用户知识水平。只输出 json。'),
      user: forceDiagnosisPrompt({ goal: session.goal, history: session.diagnosisChat }),
      temperature: 0.3,
      timeoutMs: 120000
    });
    session.diagnosis = normalizeDiagnosis(out.diagnosis || out);
    session.status = 'diagnosed';
    save(req);
    res.json({ diagnosis: session.diagnosis });
  } catch (err) {
    next(err);
  }
});

function normalizeDiagnosis(d) {
  const levels = ['零基础', '入门', '初级', '中级', '进阶'];
  const level = levels.includes(d.level) ? d.level : '入门';
  return {
    level,
    percent: clampPct(d.percent ?? 30),
    mastered: (Array.isArray(d.mastered) ? d.mastered : []).slice(0, 10).map((s) => String(s).slice(0, 40)),
    weak: (Array.isArray(d.weak) ? d.weak : []).slice(0, 10).map((s) => String(s).slice(0, 40)),
    highlights: (Array.isArray(d.highlights) ? d.highlights : []).slice(0, 6).map((s) => String(s).slice(0, 80)),
    notes: String(d.notes || '').slice(0, 400)
  };
}

/* ---------------- 学习路径生成 ---------------- */

// AI 输出 → 带校验的路径对象（流式/非流式共用）
function buildPlanFromAI(out) {
  const rawStages = Array.isArray(out.stages) ? out.stages : [];
  if (rawStages.length < 1) throw new AIError('AI 未能生成有效路径，请重试');
  const plan = {
    title: String(out.title || '个性化学习路径').slice(0, 20),
    summary: String(out.summary || '').slice(0, 120),
    advice: String(out.advice || '').slice(0, 400),
    createdAt: now(),
    stages: [],
    lastAdjust: null,
    adjustCount: 0
  };
  rawStages.slice(0, 8).forEach((rs, i) => {
    const stageId = `s${i + 1}`;
    const topics = (Array.isArray(rs.topics) ? rs.topics : []).slice(0, 8).map((rt, j) => ({
      id: `${stageId}t${j + 1}`,
      name: String(rt.name || `知识点${j + 1}`).slice(0, 40),
      hours: Math.max(1, Math.min(40, Math.round(Number(rt.hours) || 2))),
      why: String(rt.why || '').slice(0, 80),
      mastery: 0
    }));
    if (topics.length === 0) topics.push({ id: `${stageId}t1`, name: '综合练习', hours: 2, why: '', mastery: 0 });
    plan.stages.push({
      id: stageId,
      name: String(rs.name || `阶段${i + 1}`).slice(0, 24),
      goal: String(rs.goal || '').slice(0, 120),
      weeks: Math.max(1, Math.min(8, Math.round(Number(rs.weeks) || 1))),
      milestone: String(rs.milestone || '').slice(0, 120),
      resources: (Array.isArray(rs.resources) ? rs.resources : []).slice(0, 4).map((r) => String(r).slice(0, 60)),
      topics,
      start: null,
      end: null,
      status: 'pending'
    });
  });
  computeSchedule(plan);
  return plan;
}

function planTotalHours(plan) {
  return plan.stages.reduce((a, s) => a + s.topics.reduce((x, t) => x + t.hours, 0), 0);
}

// 学时预算硬校验（P1-4）：邀测「一周看懂巴菲特」预算 3.5h 被排 9h（+157%）。
// 超预算 110%（按整数小时取整为 floor，避免模型「精确踩线」）让模型重排一次
// （砍阶段/减知识点，不压单点学时），取重排后与原计划中更贴近预算者
async function enforceBudgetPlan(session, plan) {
  const budget = Math.round(Number(session.goal.dailyHours) * Number(session.goal.totalWeeks) * 7);
  const cap = Math.floor(budget * 1.1);
  if (budget <= 0 || planTotalHours(plan) <= cap) return plan;
  console.warn(`[plan] 《${plan.title}》总学时 ${planTotalHours(plan)}h 超出预算 ${budget}h 的 110%（上限 ${cap}h），让模型重排一次`);
  try {
    const out = await chatJSON({
      system: personaSystem('学习路径规划师', '擅长为目标自学者拆解可执行的学习路径。只输出 json。'),
      user:
        planGeneratePrompt({ goal: { ...session.goal, _experiences: session.experiences }, diagnosis: session.diagnosis }) +
        `\n\n【重排硬要求】你上一版把总学时排到了 ${planTotalHours(plan)} 小时，超出 ${budget} 小时预算的 110%（硬上限 ${cap} 小时，这是整数上限，必须严格小于等于它）。请重新规划：严格按上面【路径要求】里这一档预算对应的阶段数与知识点口径收敛——砍阶段或减知识点，把总学时压到 ${cap} 小时以内、且不低于学时区间下限；不要压缩单个知识点的学时。`,
      temperature: 0.4,
      timeoutMs: 240000
    });
    const rebalanced = buildPlanFromAI(out);
    if (planTotalHours(rebalanced) < planTotalHours(plan)) return rebalanced;
    console.warn(`[plan] 重排后仍 ${planTotalHours(rebalanced)}h（不低于原版），保留较贴近预算的原计划`);
  } catch (err) {
    console.warn('[plan] 预算重排失败，保留原计划（不影响生成）:', err?.message);
  }
  return plan;
}

router.post('/plan/generate', async (req, res, next) => {
  try {
    const session = req.session;
    if (!session?.diagnosis) throw new AIError('请先完成澄清与微诊断');
    const out = await chatJSON({
      system: personaSystem('学习路径规划师', '擅长为目标自学者拆解可执行的学习路径。只输出 json。'),
      user: planGeneratePrompt({
        goal: { ...session.goal, _experiences: session.experiences },
        diagnosis: session.diagnosis
      }),
      temperature: 0.5,
      timeoutMs: 240000
    });
    session.plan = await enforceBudgetPlan(session, buildPlanFromAI(out));
    session.status = 'planned';
    save(req);
    scheduleResourceEnrichment(req);
    res.json({ plan: session.plan });
  } catch (err) {
    next(err);
  }
});

// 流式规划：先逐字输出规划思路，再输出 @@PLAN@@ 后的规划 JSON
router.post('/plan/generate/stream', async (req, res, next) => {
  sseInit(res);
  const send = (obj) => sseSend(res, obj);
  const wd = attachWatchdog(res);
  try {
    const session = req.session;
    if (!session?.diagnosis) throw new AIError('请先完成澄清与微诊断');
    send({ type: 'start' });

    let full = '';
    await chatStream({
      system: personaSystem('学习路径规划师', '擅长为目标自学者拆解可执行的学习路径。'),
      user: planGenerateStreamPrompt({
        goal: { ...session.goal, _experiences: session.experiences },
        diagnosis: session.diagnosis
      }),
      temperature: 0.6,
      timeoutMs: 300000,
      onText: (t) => {
        full = t;
        wd.tick();
        send({ type: 'delta', text: stripTrailingMarker(splitStreamOutput(t, '@@PLAN@@').text, '@@PLAN@@') });
      }
    });

    const { raw } = splitStreamOutput(full, '@@PLAN@@');
    let plan = null;
    try {
      plan = buildPlanFromAI(parseJsonLoose(raw));
    } catch {
      // JSON 损坏时回退：让 AI 基于刚才的思路重新输出纯 JSON
      const out = await chatJSON({
        system: personaSystem('学习路径规划师', '只输出 json。'),
        user: `你刚才已经给出了规划思路：\n"""${splitStreamOutput(full, '@@PLAN@@').text.slice(0, 600)}"""\n\n请直接输出规划 json（结构与字段要求不变）。学习目标：${session.goal.text}；诊断：等级 ${session.diagnosis.level}（${session.diagnosis.percent}%），薄弱：${(session.diagnosis.weak || []).join('、')}；每天可投入 ${session.goal.dailyHours} 小时，期望 ${session.goal.totalWeeks} 周。`,
        temperature: 0.4,
        timeoutMs: 240000
      });
      plan = buildPlanFromAI(out);
    }

    session.plan = await enforceBudgetPlan(session, plan);
    session.status = 'planned';
    save(req);
    scheduleResourceEnrichment(req);
    send({ type: 'plan', plan, narration: splitStreamOutput(full, '@@PLAN@@').text });
    res.end();
  } catch (err) {
    send({ type: 'error', message: err?.message || 'AI 请求失败' });
    res.end();
  }
});

/* ---------------- 学习辅助：阶段打开 / 笔记 / 缺口 / 知乎 ---------------- */

router.post('/stages/open', (req, res) => {
  const session = req.session;
  const stage = getStage(session, req.body?.stageId);
  if (stage && stage.status === 'pending') {
    stage.status = 'learning';
    stage.openedAt = now(); // 相册「阶段开启」里程碑时刻（老数据无此字段则自动跳过）
  }
  save(req);
  res.json({ ok: true });
});

router.post('/notes/save', (req, res) => {
  const session = req.session;
  requirePlan(session);
  const stage = getStage(session, req.body?.stageId);
  if (!stage) throw new AIError('阶段不存在');
  const note = session.notes[stage.id] || {};
  note.raw = sanitizeMarkdown(String(req.body?.raw || '')).slice(0, 20000);
  note.updatedAt = now();
  session.notes[stage.id] = note;
  save(req);
  res.json({ ok: true });
});

router.post('/notes/organize', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const raw = session.notes[stage.id]?.raw || '';
    if (!raw.trim()) throw new AIError('请先写点笔记再让 AI 整理');

    const md = await chatText({
      system: personaSystem('笔记整理助手', '把零散笔记整理成结构清晰、纠正错误、补充解释的 Markdown。只输出 Markdown 正文。'),
      messages: [{ role: 'user', content: organizeNotesPrompt({ stage, raw }) }],
      temperature: 0.5,
      timeoutMs: 180000
    });
    const note = session.notes[stage.id] || {};
    note.organized = sanitizeMarkdown(md.trim()).slice(0, 20000);
    note.updatedAt = now();
    session.notes[stage.id] = note;
    save(req);
    res.json({ organized: note.organized });
  } catch (err) {
    next(err);
  }
});

router.post('/notes/gaps', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const note = session.notes[stage.id] || {};
    const quiz = latestGradedQuiz(session, stage.id);
    const weakHint = quiz ? quiz.result.topicScores.filter((t) => t.score < 50).map((t) => t.topic) : [];

    const out = await chatJSON({
      system: personaSystem('知识缺口检测助手', '基于笔记判断用户理解缺失。只输出 json。'),
      user: gapDetectPrompt({ stage, raw: note.raw || '', noteMastery: weakHint.length > 0 }),
      temperature: 0.3,
      timeoutMs: 180000
    });

    const gaps = (Array.isArray(out.gaps) ? out.gaps : []).slice(0, 6).map((g) => ({
      topic: String(g.topic || '其他').slice(0, 40),
      desc: String(g.desc || '').slice(0, 200),
      severity: ['高', '中', '低'].includes(g.severity) ? g.severity : '中',
      suggestion: String(g.suggestion || '').slice(0, 160)
    }));
    note.gaps = { summary: String(out.summary || '').slice(0, 300), gaps, at: now() };
    session.notes[stage.id] = note;
    save(req);
    res.json({ gaps: note.gaps });
  } catch (err) {
    next(err);
  }
});

// 知乎相关内容：基于阶段知识点检索知乎站内实测经验与全网权威资料（知乎开放平台搜索 API）
// 资源为平台返回的摘要与原文链接（带溯源 UTM），前端展示来源标注；结果走服务端 24h 缓存
// ZHIHU_RES_VERSION：检索词构造升级时递增，使旧版本缓存的 stage.zhihu 立即失效
const ZHIHU_RES_VERSION = 'v2-tool-queries';
router.post('/zhihu/related', async (req, res, next) => {
  try {
    const stage = getStage(req.session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    // 已有同版本且未过期的检索结果（如规划钩子刚写入）直接复用，避免重复消耗额度
    const existing = stage.zhihu;
    const fresh =
      existing &&
      existing.v === ZHIHU_RES_VERSION &&
      existing.updatedAt &&
      Date.now() - new Date(existing.updatedAt).getTime() < 24 * 3600 * 1000;
    const result = fresh
      ? existing
      : { ...await fetchStageResources(stage, req.session.goal), v: ZHIHU_RES_VERSION, updatedAt: now() };
    stage.zhihu = result;
    save(req);
    res.json({ stageName: stage.name, ...result });
  } catch (err) {
    next(err);
  }
});

// 知乎开放平台搜索额度（查询本身不消耗业务额度）
router.get('/zhihu/quota', async (req, res, next) => {
  try {
    const items = await zhihuQuota().catch(() => null);
    res.json({ configured: isZhihuConfigured(), items });
  } catch (err) {
    next(err);
  }
});

// 规划生成后的异步资源检索钩子：并发 ≤2 为各阶段拉取知乎/全网资源并落库，不阻塞响应；
// 检索完成后自动串一条默认路线（P1-5），把地图变成「路径的另一种视图」、复盘生长动画有处可放
function scheduleResourceEnrichment(req) {
  void enrichPlanResources(req.session)
    .then(() => dbSavePlan(req.session))
    .then(() => autoGenerateRoute(req))
    .catch((err) => console.warn('[zhihu] 路径资源批量检索失败（不影响规划）:', err?.message || err));
}

// 默认路线省份：无用户偏好时选站点丰富的云南；用户之后可在地图页随时重新生成其他省份
const DEFAULT_ROUTE_PROVINCE = '云南';

async function autoGenerateRoute(req) {
  const session = req.session;
  if (!session?.plan?.stages?.length || session.plan.route) return;
  try {
    await generateLearningRoute(session, DEFAULT_ROUTE_PROVINCE);
    dbSavePlan(session);
    console.log(`[map] 已为《${session.plan.title}》自动生成默认路线（${DEFAULT_ROUTE_PROVINCE}）`);
  } catch (err) {
    console.warn(`[map] 默认路线自动生成失败（不影响规划）: ${err?.message || err}`);
  }
}

/* ---------------- 阶段测验 ---------------- */

const QUIZ_TYPES = ['choice', 'multi', 'blank', 'judge', 'short', 'answer'];
const STRICT_NAMES = ['宽松', '适中', '严格', '精进', '苛刻'];
const DEFAULT_CONFIG = { choice: 3, multi: 0, blank: 1, judge: 1, short: 1, answer: 0 };

// 归一化题型配置：各题型 0~8，总数 1~20
function normalizeConfig(raw) {
  const cfg = { ...DEFAULT_CONFIG };
  if (raw && typeof raw === 'object') {
    for (const t of QUIZ_TYPES) {
      const n = Math.max(0, Math.min(8, Math.round(Number(raw[t]) || 0)));
      if (n > 0) cfg[t] = n;
      else delete cfg[t];
    }
  }
  let total = Object.values(cfg).reduce((a, b) => a + b, 0);
  if (total === 0) return normalizeConfig(DEFAULT_CONFIG);
  if (total > 20) {
    const scale = 20 / total;
    let acc = 0;
    for (const t of Object.keys(cfg)) {
      cfg[t] = Math.floor(cfg[t] * scale);
      acc += cfg[t];
    }
    for (const t of Object.keys(cfg)) {
      if (acc >= 20) break;
      cfg[t] += 1;
      acc += 1;
    }
    total = acc;
  }
  return cfg;
}

// 归一化 AI 出的题（六题型白名单 + 字段截断）
function normalizeQuestions(stage, rawQuestions) {
  return (Array.isArray(rawQuestions) ? rawQuestions : []).slice(0, 20).map((q, i) => ({
    id: String(q.id || `q${i + 1}`),
    type: QUIZ_TYPES.includes(q.type) ? q.type : 'short',
    topic: String(q.topic || stage.topics[0].name).slice(0, 40),
    difficulty: ['易', '中', '难'].includes(q.difficulty) ? q.difficulty : '中',
    question: String(q.question || '').slice(0, 400),
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 5).map((o) => String(o).slice(0, 120)),
    reference: String(q.reference || '').slice(0, 400)
  }));
}

router.post('/quiz/start', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const mode = req.body?.mode === 'chat' ? 'chat' : req.body?.mode === 'real' ? 'real' : 'questions';

    session.quizzes = session.quizzes.filter((q) => !(q.stageId === stage.id && q.status === 'active'));

    const quiz = {
      id: `quiz${Date.now()}`,
      stageId: stage.id,
      mode,
      status: 'active',
      startedAt: now(),
      questions: null,
      chat: [],
      result: null
    };

    if (mode === 'real') {
      // 以答代考：先检索选题（AI 关键词 → 问题发现+搜索 → AI 从严选题），无合适真题时不建测验记录
      if (!isZhihuConfigured()) {
        throw new AIError('未配置知乎开放平台密钥，以答代考暂不可用，请使用其他测验方式');
      }
      const found = await findStageQuestions(stage, session.goal);
      if (found.status !== 'ok') {
        return res.json({ status: found.status, message: found.message, quiz: null });
      }
      quiz.candidates = found.questions;
      quiz.keywords = found.keywords;
      quiz.question = null;
      quiz.answer = '';
    } else if (mode === 'questions') {
      // 配置化出题：题型×数量 + 判分严格度
      quiz.config = normalizeConfig(req.body?.config);
      quiz.strictness = ['宽松', '适中', '严格', '精进', '苛刻'].includes(req.body?.strictness) ? req.body.strictness : '适中';
      const out = await chatJSON({
        system: personaSystem('出题官', '针对学习阶段知识点按配置出测验题。只输出 json。'),
        user: quizQuestionsPrompt({ stage, experiences: session.experiences, config: quiz.config, goal: session.goal }),
        temperature: 0.7,
        timeoutMs: 180000
      });
      quiz.questions = normalizeQuestions(stage, out.questions);
      if (quiz.questions.length === 0) throw new AIError('AI 未能出题，请重试');
    } else {
      const out = await chatJSON({
        system: personaSystem('阶段测验官', '用自然聊天考察学生对本阶段知识点的掌握。只输出 json。'),
        user: quizChatTurnPrompt({ stage, experiences: session.experiences, history: [] }),
        temperature: 0.9,
        timeoutMs: 120000
      });
      const first = String(out.reply || '我们开始聊聊这个阶段学到的内容吧，先说说你觉得最有收获的一点？');
      quiz.chat.push({ role: 'assistant', content: first.slice(0, 600), ts: now() });
    }

    session.quizzes.push(quiz);
    save(req);
    res.json({ quiz: sanitizeSession(session).quizzes.find((q) => q.id === quiz.id) });
  } catch (err) {
    next(err);
  }
});

// 以答代考：记录用户挑选的真题
router.post('/quiz/real/pick', (req, res) => {
  const session = req.session;
  requirePlan(session);
  const stage = getStage(session, req.body?.stageId);
  if (!stage) throw new AIError('阶段不存在');
  const quiz = [...session.quizzes].reverse().find((q) => q.stageId === stage.id && q.status === 'active' && q.mode === 'real');
  if (!quiz?.candidates?.length) throw new AIError('没有进行中的以答代考选题，请重新开始');
  const cand = quiz.candidates[Math.round(Number(req.body?.index))];
  if (!cand) throw new AIError('所选真题不存在，请重新选择');
  quiz.question = cand;
  quiz.answer = '';
  save(req);
  res.json({ quiz: sanitizeSession(session).quizzes.find((q) => q.id === quiz.id) });
});

const activeRealGradings = new Set();
const realGradingScope = (stage, question) => JSON.stringify([
  stage.name, stage.goal, evidenceTopics(stage), question.title, question.url
]);

// 以答代考：AI 预审回答草稿，按知识点证据回写掌握度。
router.post('/quiz/real/grade', async (req, res, next) => {
  let lease;
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const answer = String(req.body?.answer || '').trim().slice(0, 6000);
    if (answer.length < 30) throw new AIError('回答太短啦，写满 30 字再让看山预审');
    const requestedId = req.body?.quizId;
    const quiz = [...session.quizzes].reverse().find((q) => q.stageId === stage.id && q.mode === 'real' &&
      (requestedId ? q.id === requestedId : q.status === 'active'));
    if (!quiz?.question) throw new AIError('请先选择一道真题再提交草稿');
    if (quiz.status === 'graded' && quiz.result && quiz.answer === answer) {
      return res.json({ quiz });
    }
    if (quiz.status !== 'active') return res.status(409).json({ error: '这次测验已经结束，请重新开始' });
    const lockKey = JSON.stringify([req.user.id, session.id, quiz.id]);
    if (activeRealGradings.has(lockKey)) return res.status(409).json({ error: '这篇回答正在评审，请稍候' });
    activeRealGradings.add(lockKey);
    lease = lockKey;

    const scope = realGradingScope(stage, quiz.question);
    // 读取摘要与主评审并行。摘要只交给独立的反馈分支。
    const { community, ...out } = await gradeRealAnswer(stage, quiz.question, answer, {
      community: questionAnswers(quiz.question.url)
    });
    // 评审等待期间可能保存了笔记或改了计划，从数据库读最新状态再合并。
    const row = getPlanRow(req.user.id, session.id);
    const latest = row ? sessionFromRow(row) : null;
    const currentStage = latest && getStage(latest, stage.id);
    const currentQuiz = latest?.quizzes.find((q) => q.id === quiz.id && q.stageId === stage.id && q.mode === 'real');
    if (!currentStage || currentQuiz?.status !== 'active' || !currentQuiz.question ||
        realGradingScope(currentStage, currentQuiz.question) !== scope) {
      return res.status(409).json({ error: '评审期间题目或阶段内容发生变更，请返回测验重新提交' });
    }
    currentQuiz.answer = answer;
    currentQuiz.community = community;
    currentQuiz.result = {
      ...out,
      unmatched: out.topicScores.filter((t) => !t.topicId).map((t) => t.topic)
    };
    finalizeQuiz(latest, currentStage, currentQuiz);
    dbSavePlan(latest);
    res.json({ quiz: currentQuiz });
  } catch (err) {
    next(err);
  } finally {
    if (lease) activeRealGradings.delete(lease);
  }
});

router.post('/quiz/chat', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const quiz = [...session.quizzes].reverse().find((q) => q.stageId === stage.id && q.status === 'active' && q.mode === 'chat');
    if (!quiz) throw new AIError('没有进行中的聊天测验，请先开始');

    const text = String(req.body?.text || '').trim();
    if (!text) throw new AIError('回答不能为空');
    quiz.chat.push({ role: 'user', content: text.slice(0, 1000), ts: now() });

    const out = await chatJSON({
      system: personaSystem('阶段测验官', '用自然聊天考察学生对本阶段知识点的掌握。只输出 json。'),
      user: quizChatTurnPrompt({ stage, experiences: session.experiences, history: quiz.chat }),
      temperature: 0.9,
      timeoutMs: 120000
    });
    const reply = String(out.reply || '好的，我们继续。').slice(0, 600);
    quiz.chat.push({ role: 'assistant', content: reply, ts: now() });

    let result = null;
    if (out.action === 'done') {
      result = await gradeChatQuiz(session, stage, quiz);
    }
    save(req);
    const safe = sanitizeSession(session).quizzes.find((q) => q.id === quiz.id);
    res.json({ reply, done: Boolean(result), quiz: safe });
  } catch (err) {
    next(err);
  }
});

// 流式聊天测验：提问逐字推送，结束轮自动阅卷
router.post('/quiz/chat/stream', async (req, res, next) => {
  sseInit(res);
  const send = (obj) => sseSend(res, obj);
  const wd = attachWatchdog(res);
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const quiz = [...session.quizzes].reverse().find((q) => q.stageId === stage.id && q.status === 'active' && q.mode === 'chat');
    if (!quiz) throw new AIError('没有进行中的聊天测验，请先开始');

    const text = String(req.body?.text || '').trim();
    if (!text) throw new AIError('回答不能为空');
    quiz.chat.push({ role: 'user', content: text.slice(0, 1000), ts: now() });
    send({ type: 'start' });

    const full = await chatStream({
      system: personaSystem('阶段测验官', '用自然聊天考察学生对本阶段知识点的掌握。'),
      user: quizChatTurnStreamPrompt({ stage, experiences: session.experiences, history: quiz.chat }),
      temperature: 0.9,
      timeoutMs: 120000,
      onText: (t) => {
        wd.tick();
        send({ type: 'delta', text: stripTrailingMarker(splitStreamOutput(t, '@@META@@').text, '@@META@@') });
      }
    });

    const { text: reply, raw } = splitStreamOutput(full, '@@META@@');
    const meta = safeParseMeta(raw);
    const finalReply = (reply || '好的，我们继续。').slice(0, 600);
    quiz.chat.push({ role: 'assistant', content: finalReply, ts: now() });

    let result = null;
    if (meta?.action === 'done') {
      result = await gradeChatQuiz(session, stage, quiz);
    }
    save(req);
    const safe = sanitizeSession(session).quizzes.find((q) => q.id === quiz.id);
    send({ type: 'done', reply: finalReply, done: Boolean(result), quiz: safe });
    res.end();
  } catch (err) {
    send({ type: 'error', message: err?.message || 'AI 请求失败' });
    res.end();
  }
});

// 交卷（出题模式）；聊天模式由 /quiz/chat(/stream) 自动触发评分
router.post('/quiz/submit', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const quiz = [...session.quizzes].reverse().find((q) => q.stageId === stage.id && q.status === 'active' && q.mode === 'questions');
    if (!quiz) throw new AIError('没有进行中的测验，请先开始');

    const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    if (answers.length === 0) throw new AIError('请至少作答一道题');
    // 答卷完整落库：用户作答与题目一并保存，供复盘页回放与 AI 复盘参考
    quiz.answers = answers.slice(0, 10).map((a) => ({
      qid: String(a.qid || '').slice(0, 20),
      answer: String(a.answer || '').slice(0, 600)
    }));
    const transcript = quiz.questions.map((q) => {
      const a = quiz.answers.find((x) => String(x.qid) === String(q.id));
      return { q: q.question, reference: q.reference, a: a ? a.answer : '（未作答）' };
    });

    quiz.result = await gradeTranscript(session, stage, transcript, quiz.strictness);
    finalizeQuiz(session, stage, quiz);
    save(req);
    res.json({ quiz: sanitizeSession(session).quizzes.find((q) => q.id === quiz.id) });
  } catch (err) {
    next(err);
  }
});

// 换题：qid=单题换题；缺省 qid=一键换整卷（仅限进行中的出题式测验）
router.post('/quiz/swap', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const quiz = [...session.quizzes].reverse().find((q) => q.stageId === stage.id && q.status === 'active' && q.mode === 'questions');
    if (!quiz?.questions?.length) throw new AIError('没有进行中的试卷，请先出题');

    const qid = req.body?.qid ? String(req.body.qid) : null;
    const out = await chatJSON({
      system: personaSystem('出题官', '按原题型与知识点重出新题，避开原题干。只输出 json。'),
      user: swapQuestionsPrompt({
        stage,
        config: quiz.config,
        existing: quiz.questions.map((q) => ({ type: q.type, question: q.question })),
        qid,
        goal: session.goal
      }),
      temperature: 0.9,
      timeoutMs: 180000
    });
    const fresh = normalizeQuestions(stage, out.questions);
    if (fresh.length === 0) throw new AIError('AI 未能换出新题，请重试');

    if (qid) {
      const idx = quiz.questions.findIndex((q) => String(q.id) === qid);
      if (idx < 0) throw new AIError('要更换的题目不存在');
      const replacement = { ...fresh[0], id: quiz.questions[idx].id, type: quiz.questions[idx].type };
      quiz.questions[idx] = replacement;
      // 该题旧作答已不适用，清除
      if (Array.isArray(quiz.answers)) quiz.answers = quiz.answers.filter((a) => String(a.qid) !== qid);
    } else {
      quiz.questions = fresh.map((q, i) => ({ ...q, id: `q${i + 1}` }));
      quiz.answers = [];
    }
    save(req);
    res.json({ quiz: sanitizeSession(session).quizzes.find((q) => q.id === quiz.id) });
  } catch (err) {
    next(err);
  }
});

// AI 推荐考评配置：按阶段掌握度分布与目标类型（理论→AI出题，实践→以答代考）。
// 结果落库到 stage.assessRec：首屏模式选择直接秒出推荐，同一阶段不重复烧 LLM（面板「重新推荐」可刷新）。
router.post('/quiz/recommend-config', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const out = await chatJSON({
      system: personaSystem('考评顾问', '根据掌握度分布与目标类型推荐考评配置。只输出 json。'),
      user: quizRecommendConfigPrompt({ stage, goal: session.goal }),
      temperature: 0.4,
      timeoutMs: 60000
    });
    let mode = ['questions', 'chat', 'real'].includes(out.mode) ? out.mode : 'questions';
    // 以答代考依赖知乎开放平台：未配置密钥时降级为 AI 出题
    if (mode === 'real' && !isZhihuConfigured()) mode = 'questions';
    const kind = out.kind === 'practice' ? 'practice' : out.kind === 'theory' ? 'theory' : null;
    const reason = String(out.reason || '').slice(0, 200);
    // 落库缓存（adjust/编辑均原地改 stage，不会丢；重推刷新 at 即可）
    stage.assessRec = { mode, kind, reason, at: now() };
    dbSavePlan(session);
    res.json({
      mode,
      kind,
      config: normalizeConfig(out.types),
      strictness: STRICT_NAMES.includes(out.strictness) ? out.strictness : '适中',
      reason
    });
  } catch (err) {
    next(err);
  }
});

async function gradeChatQuiz(session, stage, quiz) {
  const transcript = [];
  for (let i = 0; i < quiz.chat.length; i += 2) {
    const q = quiz.chat[i];
    const a = quiz.chat[i + 1];
    if (q?.role === 'assistant' && a?.role === 'user') {
      transcript.push({ q: q.content, a: a.content });
    }
  }
  quiz.result = await gradeTranscript(session, stage, transcript, quiz.strictness);
  finalizeQuiz(session, stage, quiz);
  return quiz.result;
}

async function gradeTranscript(session, stage, transcript, strictness = '适中') {
  const ask = (temperature) =>
    chatJSON({
      system: personaSystem('阅卷官', `按知识点维度、按"${strictness}"严格度为学生测验评分。只输出 json。`),
      user: gradePrompt({ stage, transcript, strictness }),
      temperature,
      timeoutMs: 180000
    });
  // DeepSeek 偶发输出损坏 JSON：降温重试一次
  let out;
  try {
    out = await ask(0.2);
  } catch {
    out = await ask(0.1);
  }
  let topicScores = (Array.isArray(out.topicScores) ? out.topicScores : []).map((t) => ({
    topic: String(t.topic || '').slice(0, 40),
    score: clampPct(t.score),
    comment: String(t.comment || '').slice(0, 120)
  }));
  // 模型漏输出 topicScores 时不再静默降级为空数组（邀测事故：95 分但掌握度全 0、却谎报已回写）——
  // 降级为用总分平铺到本阶段全部知识点，comment 标注估算口径，让掌握度回写与热力图真实生效
  if (topicScores.length === 0 && stage.topics.length > 0) {
    console.warn(`[grade] ${stage.id}「${stage.name}」模型未按知识点输出 topicScores，按总分 ${clampPct(out.overall?.score ?? 0)} 平铺估算`);
    const overall = clampPct(out.overall?.score ?? 0);
    topicScores = stage.topics.map((t) => ({
      topic: t.name,
      score: overall,
      comment: '按总分估算（模型未按知识点给分）'
    }));
  }
  return {
    gradedAt: now(),
    overall: {
      score: clampPct(out.overall?.score ?? 0),
      summary: String(out.overall?.summary || '').slice(0, 400)
    },
    topicScores,
    wrongPoints: (Array.isArray(out.wrongPoints) ? out.wrongPoints : []).slice(0, 6).map((w) => ({
      topic: String(w.topic || '').slice(0, 40),
      mistake: String(w.mistake || '').slice(0, 200),
      lesson: String(w.lesson || '').slice(0, 200)
    })),
    unmatched: topicScores.filter((t) => !matchTopic(stage, t.topic)).map((t) => t.topic)
  };
}

function finalizeQuiz(session, stage, quiz) {
  quiz.status = 'graded';
  if (stage.status === 'pending' || stage.status === 'learning') stage.status = 'tested';
  // 以答代考带评审置信度 → 抗噪加权回写；其余测验模式的 result 没有 confidence，走固定权重
  quiz.result.masteryUpdate = writeBackMastery(stage, quiz.result.topicScores, quiz.result.confidence, quiz.result.gradeVersion);
}

/* ---------------- 动态调整 ---------------- */

function buildAdjustInput(session, plan) {
  const results = session.quizzes
    .filter((q) => q.status === 'graded' && q.result)
    .slice(-3)
    .map((q) => {
      const st = getStage(session, q.stageId);
      return `阶段「${st?.name || q.stageId}」测验：总分 ${q.result.overall.score}；${q.result.topicScores
        .map((t) => `${t.topic} ${t.score}分`)
        .join('，')}`;
    })
    .join('\n');

  const gapSummary = Object.entries(session.notes)
    .filter(([, n]) => n.gaps)
    .map(([sid, n]) => `阶段「${getStage(session, sid)?.name || sid}」：${n.gaps.summary || ''}（${n.gaps.gaps.map((g) => g.topic).join('、')}）`)
    .join('\n');

  return { plan, latestResults: results, gapSummary, experiences: session.experiences };
}

router.post('/plan/adjust', async (req, res, next) => {
  try {
    const session = req.session;
    const plan = requirePlan(session);
    const out = await chatJSON({
      system: personaSystem('路径调整引擎', '基于反馈对学习路径做保守、可执行的调整。只输出 json。'),
      user: planAdjustPrompt(buildAdjustInput(session, plan)),
      temperature: 0.3,
      timeoutMs: 180000
    });
    res.json(applyAdjustment(req, out));
  } catch (err) {
    next(err);
  }
});

// 流式调整：调整思路逐字推送，随后输出 @@CHANGES@@ 后的调整 JSON
router.post('/plan/adjust/stream', async (req, res, next) => {
  sseInit(res);
  const send = (obj) => sseSend(res, obj);
  const wd = attachWatchdog(res);
  try {
    const session = req.session;
    const plan = requirePlan(session);
    send({ type: 'start' });

    let full = '';
    await chatStream({
      system: personaSystem('路径调整引擎', '基于反馈对学习路径做保守、可执行的调整。'),
      user: planAdjustStreamPrompt(buildAdjustInput(session, plan)),
      temperature: 0.4,
      timeoutMs: 240000,
      onText: (t) => {
        full = t;
        wd.tick();
        send({ type: 'delta', text: stripTrailingMarker(splitStreamOutput(t, '@@CHANGES@@').text, '@@CHANGES@@') });
      }
    });

    const { raw, text: narration } = splitStreamOutput(full, '@@CHANGES@@');
    let out = null;
    try {
      out = parseJsonLoose(raw);
    } catch {
      out = await chatJSON({
        system: personaSystem('路径调整引擎', '只输出 json。'),
        user: `你刚才的调整思路是：\n"""${narration.slice(0, 500)}"""\n\n请直接输出调整 json（含 summary、reminders、changes，结构与要求不变）。当前路径阶段：${plan.stages.map((s) => `${s.id}=${s.name}`).join('、')}。`,
        temperature: 0.3,
        timeoutMs: 180000
      });
    }
    const payload = applyAdjustment(req, out, narration);
    send({ type: 'done', ...payload });
    res.end();
  } catch (err) {
    send({ type: 'error', message: err?.message || 'AI 请求失败' });
    res.end();
  }
});

function applyAdjustment(req, out, narrationFallback) {
  const session = req.session;
  const plan = requirePlan(session);
  const { applied } = applyChanges(plan, Array.isArray(out?.changes) ? out.changes : []);
  computeSchedule(plan);
  const summary = String(out?.summary || narrationFallback || '').slice(0, 300);
  plan.lastAdjust = { at: now(), summary };
  plan.adjustCount += 1;
  save(req);
  return {
    summary,
    reminders: (Array.isArray(out?.reminders) ? out.reminders : []).slice(0, 3).map((r) => String(r).slice(0, 120)),
    applied,
    plan
  };
}

/* ---------------- 变更集：编辑器（草稿 diff）与答疑坊（对话方案）共用的落地逻辑 ---------------- */

const MAX_STAGES = 8;
const MAX_TOPICS = 12;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,24}$/; // 现有阶段 id 形如 s1、知识点形如 s1t1
const normName = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
const clampHours = (v, fallback) => Math.max(1, Math.min(40, Math.round(Number(v) || fallback)));
const clampWeeks = (v, fallback) => Math.max(1, Math.min(8, Math.round(Number(v) || fallback)));
const stageIdSet = (plan) => new Set(plan.stages.map((s) => s.id));
const topicIdSet = (plan) => new Set(plan.stages.flatMap((s) => s.topics.map((t) => t.id)));
// 客户端可为新增的阶段 / 知识点预分配 id（编辑器草稿里的临时 id），只要格式安全且不与现有冲突；否则服务端生成
function pickId(wanted, existing, fallback) {
  const id = String(wanted || '');
  return SAFE_ID_RE.test(id) && !existing.has(id) ? id : fallback();
}

// 应用一组变更。返回 { applied: 文案[], skipped: [{ index, reason }], touched: 改动过知识点或阶段名的阶段 id,
// structureChanged: 阶段集合或顺序是否变化, renamed: 是否有阶段改名 }。单条失败只记 skipped，不影响其余。
function applyChanges(plan, changes) {
  const applied = [];
  const skipped = [];
  const touched = new Set();
  let structureChanged = false;
  let renamed = false;
  const list = Array.isArray(changes) ? changes.slice(0, 40) : [];
  list.forEach((c, index) => {
    try {
      const reason = applyOne(c);
      if (reason) skipped.push({ index, reason });
    } catch (err) {
      skipped.push({ index, reason: err?.message || '应用失败' });
    }
  });
  return { applied, skipped, touched, structureChanged, renamed };

  function applyOne(c) {
    if (!c || typeof c !== 'object') return '变更格式不正确';
    const stageOf = (id) => plan.stages.find((s) => s.id === id);
    switch (c.type) {
      case 'update_topic':
      case 'update_hours': {
        const stage = stageOf(c.stageId);
        if (!stage) return '阶段不存在';
        const topic = stage.topics.find((t) => t.id === c.topicId);
        if (!topic) return '知识点不存在';
        const parts = [];
        if (c.type === 'update_hours' || c.hours != null) {
          const h = clampHours(c.hours, topic.hours);
          if (h !== topic.hours) {
            parts.push(`学时 ${topic.hours} → ${h}`);
            topic.hours = h;
          }
        }
        if (c.name != null) {
          const name = normName(c.name).slice(0, 40);
          if (!name) return '知识点名称不能为空';
          if (stage.topics.some((t) => t !== topic && normName(t.name) === name)) return `「${stage.name}」里已有知识点「${name}」`;
          if (name !== topic.name) {
            parts.push(`改名「${topic.name}」→「${name}」`);
            topic.name = name;
          }
        }
        if (c.why != null && String(c.why).slice(0, 80) !== (topic.why || '')) {
          topic.why = String(c.why).slice(0, 80);
          parts.push('更新理由');
        }
        if (!parts.length) return '';
        touched.add(stage.id);
        applied.push(`「${stage.name}」知识点「${topic.name}」：${parts.join('，')}`);
        return '';
      }
      case 'add_topic': {
        const stage = stageOf(c.stageId);
        if (!stage) return '阶段不存在';
        if (stage.topics.length >= MAX_TOPICS) return `「${stage.name}」知识点已达上限（${MAX_TOPICS} 个）`;
        const name = normName(c.name).slice(0, 40);
        if (!name) return '知识点名称不能为空';
        if (stage.topics.some((t) => normName(t.name) === name)) return `「${stage.name}」里已有知识点「${name}」`;
        const id = pickId(c.id, topicIdSet(plan), () => `${stage.id}n${Date.now() % 10000}${stage.topics.length}${Math.floor(Math.random() * 10)}`);
        const topic = { id, name, hours: clampHours(c.hours, 2), why: String(c.why || '自主补充').slice(0, 80), mastery: 0, todos: [] };
        const at = Number.isInteger(c.index) ? Math.max(0, Math.min(stage.topics.length, c.index)) : stage.topics.length;
        stage.topics.splice(at, 0, topic);
        touched.add(stage.id);
        applied.push(`向「${stage.name}」新增知识点「${name}」（${topic.hours} 小时）`);
        return '';
      }
      case 'remove_topic': {
        const stage = stageOf(c.stageId);
        if (!stage) return '阶段不存在';
        const idx = stage.topics.findIndex((t) => t.id === c.topicId);
        if (idx < 0) return '知识点不存在';
        if (stage.topics.length <= 1) return `「${stage.name}」至少要保留一个知识点`;
        const [topic] = stage.topics.splice(idx, 1);
        touched.add(stage.id);
        applied.push(`从「${stage.name}」移除知识点「${topic.name}」`);
        return '';
      }
      case 'move_topic': {
        const from = stageOf(c.fromStageId || c.stageId);
        const to = stageOf(c.toStageId);
        if (!from || !to) return '阶段不存在';
        const idx = from.topics.findIndex((t) => t.id === c.topicId);
        if (idx < 0) return '知识点不存在';
        if (from !== to && from.topics.length <= 1) return `「${from.name}」只剩这一个知识点，不能移走`;
        const [topic] = from.topics.splice(idx, 1);
        if (to !== from && to.topics.some((t) => normName(t.name) === normName(topic.name))) {
          from.topics.splice(idx, 0, topic);
          return `「${to.name}」里已有同名知识点「${topic.name}」`;
        }
        const at = Number.isInteger(c.index) ? Math.max(0, Math.min(to.topics.length, c.index)) : to.topics.length;
        to.topics.splice(at, 0, topic);
        touched.add(from.id);
        touched.add(to.id);
        applied.push(from === to ? `「${from.name}」里调整了「${topic.name}」的顺序` : `把「${topic.name}」从「${from.name}」移到「${to.name}」`);
        return '';
      }
      case 'reorder_topics': {
        const stage = stageOf(c.stageId);
        if (!stage) return '阶段不存在';
        const order = Array.isArray(c.order) ? c.order.map(String) : [];
        const byId = new Map(stage.topics.map((t) => [t.id, t]));
        const next = order.map((id) => byId.get(id)).filter(Boolean);
        for (const t of stage.topics) if (!next.includes(t)) next.push(t);
        if (next.length !== stage.topics.length) return '';
        if (!next.some((t, i) => stage.topics[i] !== t)) return '';
        stage.topics = next;
        applied.push(`调整了「${stage.name}」的知识点顺序`);
        return '';
      }
      case 'update_stage':
      case 'update_stage_weeks': {
        const stage = stageOf(c.stageId);
        if (!stage) return '阶段不存在';
        const parts = [];
        if (c.type === 'update_stage_weeks' || c.weeks != null) {
          const w = clampWeeks(c.weeks, stage.weeks);
          if (w !== stage.weeks) {
            parts.push(`周期 ${stage.weeks} → ${w} 周`);
            stage.weeks = w;
          }
        }
        if (c.name != null) {
          const name = normName(c.name).slice(0, 24);
          if (!name) return '阶段名称不能为空';
          if (plan.stages.some((s) => s !== stage && normName(s.name) === name)) return `已有同名阶段「${name}」`;
          if (name !== stage.name) {
            parts.push(`改名「${stage.name}」→「${name}」`);
            stage.name = name;
            touched.add(stage.id);
            renamed = true;
          }
        }
        if (c.goal != null && String(c.goal).slice(0, 120) !== (stage.goal || '')) {
          stage.goal = String(c.goal).slice(0, 120);
          parts.push('更新阶段目标');
        }
        if (!parts.length) return '';
        applied.push(`阶段「${stage.name}」：${parts.join('，')}`);
        return '';
      }
      case 'add_stage': {
        if (plan.stages.length >= MAX_STAGES) return `阶段数已达上限（${MAX_STAGES} 个）`;
        const name = normName(c.name).slice(0, 24) || '巩固阶段';
        if (plan.stages.some((s) => normName(s.name) === name)) return `已有同名阶段「${name}」`;
        const id = pickId(c.id, stageIdSet(plan), () => `s${Date.now() % 100000}${plan.stages.length}`);
        const topics = (Array.isArray(c.topics) ? c.topics : [])
          .slice(0, MAX_TOPICS)
          .map((t, j) => ({
            id: pickId(t?.id, topicIdSet(plan), () => `${id}t${j + 1}`),
            name: normName(t?.name).slice(0, 40) || `知识点${j + 1}`,
            hours: clampHours(t?.hours, 2),
            why: String(t?.why || '').slice(0, 80),
            mastery: 0,
            todos: []
          }));
        if (topics.length === 0) topics.push({ id: `${id}t1`, name: '综合巩固', hours: 2, why: '', mastery: 0, todos: [] });
        const newStage = {
          id,
          name,
          goal: String(c.goal || '').slice(0, 120),
          weeks: clampWeeks(c.weeks, 1),
          milestone: String(c.milestone || '').slice(0, 120),
          resources: [],
          topics,
          start: null,
          end: null,
          status: 'pending'
        };
        const after = c.afterStageId ? plan.stages.findIndex((s) => s.id === c.afterStageId) : -1;
        plan.stages.splice(after >= 0 ? after + 1 : plan.stages.length, 0, newStage);
        structureChanged = true;
        applied.push(`新增阶段「${name}」（${topics.length} 个知识点）`);
        return '';
      }
      case 'remove_stage': {
        if (plan.stages.length <= 1) return '至少要保留一个阶段';
        const idx = plan.stages.findIndex((s) => s.id === c.stageId);
        if (idx < 0) return '阶段不存在';
        const [stage] = plan.stages.splice(idx, 1);
        structureChanged = true;
        applied.push(`移除阶段「${stage.name}」`);
        return '';
      }
      case 'reorder_stages': {
        const order = Array.isArray(c.order) ? c.order.map(String) : [];
        const byId = new Map(plan.stages.map((s) => [s.id, s]));
        const next = order.map((id) => byId.get(id)).filter(Boolean);
        for (const s of plan.stages) if (!next.includes(s)) next.push(s);
        if (next.length !== plan.stages.length) return '';
        if (!next.some((s, i) => plan.stages[i] !== s)) return '';
        plan.stages = next;
        structureChanged = true;
        applied.push('调整了阶段顺序');
        return '';
      }
      default:
        return `不支持的变更类型：${String(c.type).slice(0, 30)}`;
    }
  }
}

// 把一条变更说成用户看得懂的话（答疑坊的方案卡片用；按当前路径里的名称描述）
function describeChange(plan, c) {
  if (!c || typeof c !== 'object') return '';
  const stageOf = (id) => plan.stages.find((s) => s.id === id);
  const topicOf = (stageId, topicId) => stageOf(stageId)?.topics.find((t) => t.id === topicId);
  switch (c.type) {
    case 'update_topic':
    case 'update_hours': {
      const topic = topicOf(c.stageId, c.topicId);
      if (!topic) return '';
      const parts = [];
      if (c.hours != null && c.hours !== topic.hours) parts.push(`学时 ${topic.hours} → ${clampHours(c.hours, topic.hours)}`);
      if (c.name != null && normName(c.name) !== topic.name) parts.push(`改名为「${normName(c.name)}」`);
      if (c.why != null) parts.push('更新理由');
      return parts.length ? `「${stageOf(c.stageId).name}」知识点「${topic.name}」：${parts.join('，')}` : '';
    }
    case 'add_topic':
      return `「${stageOf(c.stageId)?.name || ''}」新增知识点「${normName(c.name)}」（${clampHours(c.hours, 2)} 小时）`;
    case 'remove_topic':
      return `「${stageOf(c.stageId)?.name || ''}」移除知识点「${topicOf(c.stageId, c.topicId)?.name || ''}」`;
    case 'move_topic':
      return `把「${topicOf(c.fromStageId || c.stageId, c.topicId)?.name || ''}」从「${stageOf(c.fromStageId || c.stageId)?.name || ''}」移到「${stageOf(c.toStageId)?.name || ''}」`;
    case 'reorder_topics':
      return `调整「${stageOf(c.stageId)?.name || ''}」的知识点顺序`;
    case 'update_stage':
    case 'update_stage_weeks': {
      const stage = stageOf(c.stageId);
      if (!stage) return '';
      const parts = [];
      if (c.weeks != null && c.weeks !== stage.weeks) parts.push(`周期 ${stage.weeks} → ${clampWeeks(c.weeks, stage.weeks)} 周`);
      if (c.name != null && normName(c.name) !== stage.name) parts.push(`改名为「${normName(c.name)}」`);
      if (c.goal != null) parts.push('更新阶段目标');
      return parts.length ? `阶段「${stage.name}」：${parts.join('，')}` : '';
    }
    case 'add_stage':
      return `新增阶段「${normName(c.name) || '巩固阶段'}」（${(Array.isArray(c.topics) ? c.topics : []).length || 1} 个知识点）`;
    case 'remove_stage':
      return `移除阶段「${stageOf(c.stageId)?.name || ''}」`;
    case 'reorder_stages':
      return '调整阶段顺序';
    default:
      return '';
  }
}

// 统一落地：应用变更集 → 连带处理（资源缓存 / 路线 / 攻略 / 删阶段清理）→ 记录编辑历史 → 重算日程 → 保存
function applyPlanChanges(req, changes, source) {
  const session = req.session;
  const plan = requirePlan(session);
  const { applied, skipped, touched, structureChanged, renamed } = applyChanges(plan, changes);
  if (structureChanged) {
    const ids = stageIdSet(plan);
    for (const sid of Object.keys(session.notes || {})) if (!ids.has(sid)) delete session.notes[sid];
    session.quizzes = (session.quizzes || []).filter((q) => ids.has(q.stageId));
    session.reviews = (session.reviews || []).filter((r) => ids.has(r.stageId));
    if (plan.route) plan.route.needsRefresh = true;
  }
  // 阶段改名后同步路线里的阶段名快照（学习地图站牌用）
  if (plan.route) {
    for (const st of plan.route.stations || []) {
      const stage = plan.stages.find((s) => s.id === st.stageId);
      if (stage) st.stageName = stage.name;
    }
  }
  // 知识点或阶段名变了的阶段：知乎资源重新检索
  for (const sid of touched) {
    const st = plan.stages.find((s) => s.id === sid);
    if (st) delete st.zhihu;
  }
  // 毕业攻略按阶段名写成，阶段改名或增删后视为过期
  if (plan.travel && !plan.travel.stale) {
    const stale = structureChanged || (plan.travel.days || []).some((d) => !plan.stages.some((s) => s.name === d.stage));
    if (stale) plan.travel.stale = true;
  }
  if (applied.length) {
    plan.editHistory = [...(plan.editHistory || []), { at: now(), source, summary: applied.slice(0, 6), count: applied.length }].slice(-20);
  }
  computeSchedule(plan);
  save(req);
  return { plan, applied, skipped };
}

// 草稿 diff：把编辑器提交的 stages 草稿与当前路径按 id 配对，生成变更集。
// 顺序：既有阶段字段改动 → 新增阶段（带知识点）→ 每个阶段内：新增知识点 → 跨阶段移动 + 字段改动 → 删除 → 重排 → 删除阶段 → 阶段重排。
// 新增的阶段 / 知识点沿用草稿里的临时 id，之后的重排才能引用它们
function diffStages(current, draft) {
  const changes = [];
  const curById = new Map(current.map((s) => [s.id, s]));
  const curTopic = new Map();
  for (const s of current) for (const t of s.topics) curTopic.set(t.id, { stage: s, topic: t });

  for (const ds of draft) {
    const cs = curById.get(ds.id);
    if (!cs) continue;
    if (normName(ds.name) !== normName(cs.name) || String(ds.goal || '') !== (cs.goal || '') || Number(ds.weeks) !== cs.weeks) {
      changes.push({
        type: 'update_stage',
        stageId: cs.id,
        name: normName(ds.name).slice(0, 24),
        goal: String(ds.goal || '').slice(0, 120),
        weeks: clampWeeks(ds.weeks, cs.weeks)
      });
    }
  }
  draft.forEach((ds, i) => {
    if (curById.has(ds.id)) return;
    const prev = draft[i - 1];
    changes.push({
      type: 'add_stage',
      id: ds.id,
      afterStageId: prev ? prev.id : undefined,
      name: normName(ds.name).slice(0, 24),
      goal: String(ds.goal || '').slice(0, 120),
      weeks: clampWeeks(ds.weeks, 1),
      topics: (ds.topics || []).map((t) => ({ id: t.id, name: normName(t.name).slice(0, 40), hours: clampHours(t.hours, 2), why: String(t.why || '').slice(0, 80) }))
    });
  });
  for (const ds of draft) {
    const cs = curById.get(ds.id);
    if (!cs) continue;
    const drTopics = ds.topics || [];
    // 新增（按草稿位置插入）
    drTopics.forEach((dt, i) => {
      if (curTopic.has(dt.id)) return;
      changes.push({ type: 'add_topic', id: dt.id, stageId: cs.id, name: normName(dt.name).slice(0, 40), hours: clampHours(dt.hours, 2), why: String(dt.why || '自主补充').slice(0, 80), index: i });
    });
    // 跨阶段移动 + 字段改动
    for (const dt of drTopics) {
      const ct = curTopic.get(dt.id);
      if (!ct) continue;
      if (ct.stage !== cs) changes.push({ type: 'move_topic', fromStageId: ct.stage.id, topicId: ct.topic.id, toStageId: cs.id });
      const name = normName(dt.name).slice(0, 40);
      const hours = clampHours(dt.hours, ct.topic.hours);
      const why = String(dt.why || '').slice(0, 80);
      const patch = { type: 'update_topic', stageId: cs.id, topicId: ct.topic.id };
      if (name !== normName(ct.topic.name)) patch.name = name;
      if (hours !== ct.topic.hours) patch.hours = hours;
      if (why !== (ct.topic.why || '')) patch.why = why;
      if (Object.keys(patch).length > 3) changes.push(patch);
    }
    // 删除：当前有、草稿里没有（出现在草稿其他阶段的是移动，不算删除）
    for (const ct of cs.topics) {
      const moved = draft.some((other) => other !== ds && (other.topics || []).some((t) => t.id === ct.id));
      if (!moved && !drTopics.some((t) => t.id === ct.id)) changes.push({ type: 'remove_topic', stageId: cs.id, topicId: ct.id });
    }
    // 顺序：共同知识点的相对顺序变了就整体重排
    const drIds = drTopics.map((t) => t.id);
    const curIds = cs.topics.map((t) => t.id).filter((id) => drIds.includes(id));
    const common = drIds.filter((id) => curIds.includes(id));
    if (common.join('|') !== curIds.join('|')) changes.push({ type: 'reorder_topics', stageId: cs.id, order: drIds });
  }
  for (const cs of current) if (!draft.some((ds) => ds.id === cs.id)) changes.push({ type: 'remove_stage', stageId: cs.id });
  const drOrder = draft.map((s) => s.id);
  const curOrder = current.map((s) => s.id).filter((id) => drOrder.includes(id));
  const commonStages = drOrder.filter((id) => curOrder.includes(id));
  if (commonStages.join('|') !== curOrder.join('|')) changes.push({ type: 'reorder_stages', order: drOrder });
  return changes;
}

// 校验编辑器草稿：返回问题列表（空数组 = 通过）
function validateDraft(draft) {
  const issues = [];
  if (!Array.isArray(draft) || draft.length === 0) return ['至少要保留一个阶段'];
  if (draft.length > MAX_STAGES) issues.push(`阶段最多 ${MAX_STAGES} 个`);
  const stageIds = new Set();
  const topicIds = new Set();
  draft.forEach((s, i) => {
    if (!s || typeof s !== 'object') {
      issues.push(`第 ${i + 1} 个阶段格式不正确`);
      return;
    }
    const label = normName(s.name) || `第 ${i + 1} 个阶段`;
    if (!normName(s.name)) issues.push(`${label}还没有名称`);
    if (!SAFE_ID_RE.test(String(s.id || ''))) issues.push(`${label}的 id 不合法`);
    else if (stageIds.has(s.id)) issues.push(`阶段 id 重复：${s.id}`);
    else stageIds.add(s.id);
    if (!Array.isArray(s.topics) || s.topics.length === 0) issues.push(`阶段「${label}」至少要有一个知识点`);
    const names = new Set();
    (Array.isArray(s.topics) ? s.topics : []).forEach((t) => {
      const name = normName(t?.name);
      if (!name) issues.push(`阶段「${label}」里有知识点没有名称`);
      if (names.has(name)) issues.push(`阶段「${label}」里知识点「${name}」重名`);
      names.add(name);
      if (!SAFE_ID_RE.test(String(t?.id || ''))) issues.push(`知识点「${name}」的 id 不合法`);
      else if (topicIds.has(t.id)) issues.push(`知识点 id 重复：${t.id}`);
      else topicIds.add(t.id);
    });
  });
  return issues;
}

// 编辑器保存：整份草稿提交 → diff 成变更集 → 统一落地
router.post('/plan/edit', (req, res, next) => {
  try {
    const session = req.session;
    const plan = requirePlan(session);
    const draft = req.body?.stages;
    const issues = validateDraft(draft);
    if (issues.length) return res.status(400).json({ error: issues[0], issues });
    const changes = diffStages(plan.stages, draft);
    const out = applyPlanChanges(req, changes, 'editor');
    res.json({ applied: out.applied, skipped: out.skipped, plan: out.plan });
  } catch (err) {
    next(err);
  }
});

// 变更集直接落地（答疑坊的对话方案确认后调用）
router.post('/plan/changes', (req, res, next) => {
  try {
    requirePlan(req.session);
    const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
    if (changes.length === 0) throw new AIError('没有要应用的修改');
    const source = req.body?.source === 'tutor' ? 'tutor' : 'manual';
    const out = applyPlanChanges(req, changes, source);
    if (out.applied.length === 0) {
      return res.status(400).json({ error: out.skipped[0]?.reason || '这些修改没有生效', issues: out.skipped.map((s) => s.reason), skipped: out.skipped });
    }
    res.json({ applied: out.applied, skipped: out.skipped, plan: out.plan });
  } catch (err) {
    next(err);
  }
});

// 看山为某个阶段推荐候选知识点（不落库，用户在编辑器里勾选后随草稿保存）
router.post('/plan/suggest-topics', async (req, res, next) => {
  try {
    const session = req.session;
    const plan = requirePlan(session);
    const stage = req.body?.stageId ? getStage(session, req.body.stageId) : null;
    const stageName = normName(stage ? stage.name : req.body?.name).slice(0, 24);
    if (!stageName) throw new AIError('请先填写阶段名称');
    const existing = (Array.isArray(req.body?.existing) ? req.body.existing : stage ? stage.topics.map((t) => t.name) : []).map(normName).filter(Boolean);
    const out = await chatJSON({
      system: personaSystem('知识点策划', '为学习阶段推荐候选知识点，只输出 json。'),
      user: suggestTopicsPrompt({
        planTitle: plan.title,
        goalText: session.goal?.text || '',
        stageName,
        stageGoal: String(stage ? stage.goal : req.body?.goal || '').slice(0, 120),
        weeks: stage?.weeks || Number(req.body?.weeks) || 1,
        existing,
        hint: String(req.body?.hint || '').slice(0, 120)
      }),
      temperature: 0.7,
      timeoutMs: 90000
    });
    const seen = new Set(existing);
    const topics = [];
    for (const t of Array.isArray(out.topics) ? out.topics : []) {
      const name = normName(t?.name).slice(0, 40);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      topics.push({ name, hours: clampHours(t?.hours, 2), why: String(t?.why || '').slice(0, 80) });
      if (topics.length >= 5) break;
    }
    if (topics.length === 0) throw new AIError('看山这次没想到合适的知识点，换个说法再试一次');
    res.json({ topics });
  } catch (err) {
    next(err);
  }
});

/* ---------------- 阶段详情：用户自主管理 ---------------- */

// 手动编辑：新增/移除知识点、调整周数、TodoList 勾选与新增（直接写库并重算日程）
router.post('/plan/manual-edit', (req, res) => {
  const session = req.session;
  requirePlan(session);
  const plan = session.plan;
  const stage = getStage(session, req.body?.stageId);
  if (!stage) throw new AIError('阶段不存在');
  const action = String(req.body?.action || '');
  let applied = '';

  if (action === 'add_topic') {
    const name = String(req.body?.name || '').trim().slice(0, 40);
    if (!name) throw new AIError('请填写知识点名称');
    const id = `${stage.id}m${Date.now() % 100000}`;
    stage.topics.push({
      id,
      name,
      hours: Math.max(1, Math.min(40, Math.round(Number(req.body?.hours) || 2))),
      why: String(req.body?.why || '自主补充').slice(0, 80),
      mastery: 0,
      todos: []
    });
    applied = `向「${stage.name}」新增知识点「${name}」`;
  } else if (action === 'remove_topic') {
    if (stage.topics.length <= 1) throw new AIError('至少要保留一个知识点');
    const idx = stage.topics.findIndex((t) => t.id === req.body?.topicId);
    if (idx < 0) throw new AIError('知识点不存在');
    applied = `移除知识点「${stage.topics[idx].name}」`;
    stage.topics.splice(idx, 1);
  } else if (action === 'set_weeks') {
    stage.weeks = Math.max(1, Math.min(8, Math.round(Number(req.body?.weeks) || stage.weeks)));
    applied = `调整「${stage.name}」周期为 ${stage.weeks} 周`;
  } else if (action === 'toggle_todo') {
    const topic = stage.topics.find((t) => t.id === req.body?.topicId);
    const ti = Math.round(Number(req.body?.todoIndex));
    if (!topic || !Array.isArray(topic.todos) || !topic.todos[ti]) throw new AIError('任务不存在');
    const td = topic.todos[ti];
    if (td && typeof td === 'object') td.done = !td.done;
    else topic.todos[ti] = { text: String(td), done: true };
    applied = '更新任务完成状态';
  } else if (action === 'add_todo') {
    const topic = stage.topics.find((t) => t.id === req.body?.topicId);
    const text = String(req.body?.text || '').trim().slice(0, 40);
    if (!topic || !text) throw new AIError('请填写任务内容');
    if (!Array.isArray(topic.todos)) topic.todos = [];
    topic.todos.push({ text, done: false });
    applied = `向「${topic.name}」新增任务`;
  } else {
    throw new AIError('未知的编辑操作');
  }

  computeSchedule(plan);
  save(req);
  res.json({ ok: true, applied, plan });
});

/* ---------------- 激励系统·学习地图 ---------------- */

// 可选省级行政区列表
router.get('/plan/route/regions', (req, res) => {
  res.json({ regions: REGIONS });
});

// 生成学习路线：省份 → AI 把各阶段映射到省内地点串联成线（存 plan.route）
// 抽成函数供两处调用：用户在地图页手动生成 / 路径生成成功后自动串默认路线（P1-5）
async function generateLearningRoute(session, province) {
  const plan = requirePlan(session);
  const cities = REGION_CITIES[province];
  if (!cities) throw new AIError('暂不支持该地区，请从列表中选择');

  const out = await chatJSON({
    system: personaSystem('学习路线规划师', `把学习阶段映射到${province}省内的旅行路线上。只输出 json。`),
    user: mapRoutePrompt({ province, cities, stages: plan.stages }),
    temperature: 0.4,
    timeoutMs: 120000
  });

  const stageIndex = new Map(plan.stages.map((s, i) => [s.id, i]));
  const stations = (Array.isArray(out.stations) ? out.stations : [])
    .map((st, i) => {
      const stage = plan.stages.find((s) => s.id === st.stageId) || plan.stages[i];
      if (!stage) return null;
      const city =
        cities.find((c) => c[0] === st.place) ||
        cities.find((c) => st.place && (c[0].includes(st.place) || String(st.place).includes(c[0])));
      if (!city) return null;
      return {
        stageId: stage.id,
        stageName: stage.name,
        place: city[0],
        lon: Number(city[1]),
        lat: Number(city[2]),
        blurb: String(st.blurb || '').slice(0, 80)
      };
    })
    .filter(Boolean)
    .sort((a, b) => (stageIndex.get(a.stageId) ?? 0) - (stageIndex.get(b.stageId) ?? 0));
  if (stations.length === 0) throw new AIError('路线生成失败，请重试');

  plan.route = { province, stations, intro: String(out.intro || '').slice(0, 120) };
  return plan.route;
}

router.post('/plan/route', async (req, res, next) => {
  try {
    const route = await generateLearningRoute(req.session, String(req.body?.province || '').trim());
    save(req);
    res.json({ route });
  } catch (err) {
    next(err);
  }
});

// 学习地图站台内容（P1-5）：真实地名 + 阶段知识点做检索词，让地图成为「社区内容的空间化入口」。
// 走 zhihu.js 24h 缓存；检索失败如实降级（前端展示空态，不阻塞地图）
router.post('/plan/map-station', async (req, res, next) => {
  try {
    const session = req.session;
    const plan = requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');
    const station = (plan.route?.stations || []).find((st) => st.stageId === stage.id);
    const place = station?.place || '';
    const topic = stage.topics[0]?.name || stage.name;
    const query = `${place} ${stage.name} ${topic}`.trim().slice(0, 40);
    if (!isZhihuConfigured()) {
      return res.json({ query, station: place, status: 'unconfigured', items: [], cachedAt: null });
    }
    const out = await zhihuSearch(query, { count: 5 });
    res.json({ query, station: place, ...out });
  } catch (err) {
    next(err);
  }
});

/* ---------------- 复盘与经验沉淀 ---------------- */

router.post('/review', async (req, res, next) => {
  try {
    const session = req.session;
    requirePlan(session);
    const stage = getStage(session, req.body?.stageId);
    if (!stage) throw new AIError('阶段不存在');

    const quiz = latestGradedQuiz(session, stage.id);
    const note = session.notes[stage.id] || {};

    // 组装实际作答记录（答卷回放数据），让复盘 AI 引用用户真实写过/说过的内容
    let quizRecord = null;
    if (quiz) {
      quizRecord = {
        mode: quiz.mode === 'real' ? '以答代考（知乎真题）' : quiz.mode === 'chat' ? '自然聊天式' : '看山出题式',
        gradedAt: quiz.result?.gradedAt
      };
      if (quiz.mode === 'questions') {
        quizRecord.responses = (quiz.questions || []).map((q) => ({
          question: q.question,
          topic: q.topic,
          userAnswer: quiz.answers?.find((a) => String(a.qid) === String(q.id))?.answer || '（未作答）'
        }));
      } else if (quiz.mode === 'chat') {
        quizRecord.responses = quiz.chat.map((m) => ({ role: m.role, content: m.content }));
      } else if (quiz.mode === 'real' && quiz.question) {
        quizRecord.responses = [{
          question: quiz.question.title,
          questionUrl: quiz.question.url,
          userAnswer: quiz.answer || '（未作答）'
        }];
      }
    }

    const out = await chatJSON({
      system: personaSystem('复盘教练', '帮学生沉淀错误经验与正面经验，供后续规划主动提醒。只输出 json。'),
      user: reviewPrompt({
        stage,
        quizResult: quiz?.result
          ? {
              overall: quiz.result.overall,
              topicScores: quiz.result.topicScores,
              wrongPoints: quiz.result.wrongPoints
            }
          : null,
        quizRecord,
        notesRaw: note.raw || '',
        gaps: note.gaps || null
      }),
      temperature: 0.5,
      timeoutMs: 180000
    });

    const review = {
      id: `rev${Date.now()}`,
      stageId: stage.id,
      stageName: stage.name,
      at: now(),
      summary: String(out.summary || '').slice(0, 400),
      errorLessons: (Array.isArray(out.errorLessons) ? out.errorLessons : []).slice(0, 3),
      positiveLessons: (Array.isArray(out.positiveLessons) ? out.positiveLessons : []).slice(0, 3),
      nextSuggestion: String(out.nextSuggestion || '').slice(0, 200)
    };
    session.reviews.push(review);
    stage.status = 'reviewed';
    // 重新复盘：替换本阶段上一轮复盘写入的自动经验，避免多轮测验后经验库重复堆积
    // （历史复盘记录本身保留在 reviews 数组里，相册的旅程时刻不受影响）
    const prevSource = `复盘·${stage.name}`;
    if (session.reviews.filter((r) => r.stageId === stage.id).length > 1) {
      session.experiences = session.experiences.filter((e2) => e2.source !== prevSource);
    }
    addExperiences(session, review.errorLessons, 'error', `复盘·${stage.name}`);
    addExperiences(session, review.positiveLessons, 'positive', `复盘·${stage.name}`);
    save(req);
    res.json({ review });
  } catch (err) {
    next(err);
  }
});

router.get('/experiences', (req, res) => {
  res.json({ experiences: req.session?.experiences || [] });
});

// 手动添加经验（经验库自主管理）
router.post('/experiences', (req, res) => {
  const session = req.session;
  if (!session) throw new AIError('当前没有活动计划');
  const type = req.body?.type === 'error' ? 'error' : 'positive';
  const title = String(req.body?.title || '').trim();
  if (!title) throw new AIError('请填写经验标题');
  session.experiences.push({
    id: `exp${Date.now()}m${session.experiences.length}`,
    type,
    title: title.slice(0, 60),
    detail: String(req.body?.detail || '').slice(0, 300),
    source: '手动添加',
    at: now()
  });
  save(req);
  res.json({ ok: true, experiences: session.experiences });
});

// 移除单条经验（用户自主管理）
router.delete('/experiences/:expId', (req, res) => {
  const session = req.session;
  if (!session) throw new AIError('当前没有活动计划');
  const idx = session.experiences.findIndex((e) => e.id === req.params.expId);
  if (idx < 0) throw new AIError('该经验不存在或已被移除');
  session.experiences.splice(idx, 1);
  save(req);
  res.json({ ok: true, experiences: session.experiences });
});

/* ---------------- 知识指纹（manual 轨）与知乎 OAuth（12-05 开赛后激活） ----------------
   双轨设计：下游只认 getFingerprint()，不关心来源。本阶段 manual 轨是主力数据源；
   OAuth 未配置时所有 oauth 路由如实返回 not_configured（HTTP 200，前端显示「开赛后开放」），
   绝不伪造收藏夹数据或「已授权」状态——参赛合规红线。 */

router.get('/me/fingerprint', (req, res) => {
  const fingerprint = getFingerprint(req.user.id);
  res.json({
    fingerprint,
    fingerprintTerrain: fingerprintTerrainHint(fingerprint),
    oauth: { configured: isOAuthConfigured() }
  });
});

// manual 轨：用户勾选/输入感兴趣的领域与大致水平，或粘贴几条知乎收藏标题 → AI 归纳成指纹落库。
// AI 失败时降级为直接用用户原始输入构造（如实标注 evidence=用户自述），保证闭环可演示
router.post('/me/fingerprint', async (req, res, next) => {
  try {
    const body = req.body || {};
    const domains = (Array.isArray(body.domains) ? body.domains : [])
      .map((s) => String(s || '').trim().slice(0, 30))
      .filter(Boolean)
      .slice(0, 8);
    const titles = (Array.isArray(body.favoriteTitles) ? body.favoriteTitles : [])
      .map((s) => String(s || '').trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 10);
    const levelDesc = String(body.levelDesc || '').trim().slice(0, 200);
    const style = String(body.style || '').trim().slice(0, 20);
    if (domains.length === 0 && titles.length === 0) {
      throw new AIError('请至少填写一个感兴趣的领域，或粘贴几条收藏标题');
    }

    let fp = null;
    try {
      const out = await chatJSON({
        system: personaSystem('知识指纹分析师', '把用户提供的兴趣线索归纳成结构化知识指纹。只输出 json。'),
        user: fingerprintFromManualPrompt({ domains, levelDesc, style, titles }),
        temperature: 0.3,
        timeoutMs: 120000
      });
      fp = normalizeFingerprint(out);
    } catch (err) {
      console.warn('[fingerprint] AI 归纳失败，降级为用户原始输入:', err?.message);
    }
    if (!fp || fp.domains.length === 0) {
      fp = normalizeFingerprint({
        domains: domains.map((name) => ({ name, weight: 0.6, evidence: '用户自述' })),
        depth: {},
        style,
        followees: []
      });
    }
    if (fp.domains.length === 0) throw new AIError('没能从这些线索里归纳出知识领域，请换个描述再试');
    saveUserFingerprint(req.user.id, 'manual', fp);
    // 素材包留存（Clarify 层个性化候选引用；manual 轨素材 = 勾选领域 + 粘贴标题）
    saveInterestMaterial(req.user.id, {
      favTitles: titles,
      favlists: [],
      followees: [],
      domains: fp.domains.map((d) => ({ name: d.name, weight: d.weight, evidence: d.evidence })),
      fromManual: true,
      extractedAt: now()
    });
    res.json({ fingerprint: { source: 'manual', status: 'ok', ...fp, updatedAt: now() } });
  } catch (err) {
    next(err);
  }
});

// 断开指纹（清空画像，回到无指纹路径；oauth 轨启用后此处同时撤销授权关系）
router.delete('/me/fingerprint', (req, res) => {
  removeFingerprint(req.user.id);
  res.json({ ok: true });
});

// OAuth 授权跳转：两种模式——
//   登录流（登录页「使用知乎账号登录」，未登录）：cookie 主体为随机 nonce，回调按知乎身份自动建号/进入；
//   绑定流（已登录用户在「我的」页授权）：cookie 主体为 userId，回调把知乎身份绑到当前账号并归纳指纹。
// 未配置回调地址时如实返回 not_configured。
router.get('/zhihu/oauth/authorize', (req, res) => {
  if (!isOAuthConfigured()) {
    return res.json({ status: 'not_configured', message: '知乎 OAuth 尚未配置回调地址（ZHIHU_OAUTH_REDIRECT_URI），暂不能发起授权' });
  }
  // 游客同样走登录流：游客持有体验 token（req.user 存在），但横幅 / 登录页发起的知乎授权要建号或进入
  // 正式账号并换发 token，不能走「我的」页的绑定流——那会把知乎身份绑到一次性游客账号上，登录后仍是游客。
  // 注意 req.user 是数据库原始行，没有 guest 字段，游客判定只能用 isGuestUser（看 username 前缀）
  const loginMode = !req.user || isGuestUser(req.user);
  // returnTo：授权成功后回到哪个页面（clarify=澄清层 / new-plan=向导 / onboarding=新手指导，默认 me）
  const RETURN_TO = { clarify: '#/clarify', 'new-plan': '#/new-plan', onboarding: '#/home' };
  const returnToRaw = String(req.query?.returnTo || 'me').trim();
  const returnTo = RETURN_TO[returnToRaw] ? returnToRaw : 'me';
  // state：官方实测回调可能不回传，故仅作为「回传则强校验」的通道；主要身份通道是下面的签名 cookie
  const state = crypto.randomBytes(8).toString('hex');
  if (loginMode) {
    dbSetFlag(req.user?.id || 'anonymous', `oauth_state:${state}`, `LOGIN:${Date.now()}:${returnTo}`);
    res.setHeader('Set-Cookie', oauthCookieHeader(newLoginNonceSubject()));
  } else {
    dbSetFlag(req.user.id, `oauth_state:${state}`, `${req.user.id}:${Date.now()}:${returnTo}`);
    res.setHeader('Set-Cookie', oauthCookieHeader(req.user.id));
  }
  // 回跳页兜底 cookie（state 未回传时用；非敏感路由信息）
  res.cookie('zhidao_oauth_return', returnTo, { maxAge: 600000, httpOnly: true, sameSite: 'lax', path: '/' });
  res.json({ status: 'ok', url: buildAuthorizeUrl(state), mode: loginMode ? 'login' : 'bind', returnTo });
});

// OAuth 公开状态（登录页用）：是否可发起知乎登录 + 回调域名（公开配置，供前端提示授权后进入哪个域名）
router.get('/zhihu/oauth/status', (req, res) => {
  res.json({
    configured: isOAuthConfigured(),
    redirectOrigin: oauthRedirectOrigin(),
    message: isOAuthConfigured() ? '' : '知乎 OAuth 尚未配置回调地址（ZHIHU_OAUTH_REDIRECT_URI），暂不能发起授权'
  });
});

// 一次性登录码（内存态，5 分钟 / 单次有效）：知乎回调后 SPA 用它换应用 token——
// 避免 token 出现在重定向 URL、浏览器历史与服务端日志里
const loginCodes = new Map();
const LOGIN_CODE_TTL_MS = 5 * 60 * 1000;
// pending 非空表示「该知乎身份还没有任何对应的账号」：由 login-exchange 结合浏览器里的游客凭证
// 决定原地升级发起游客（保数据）还是全新建号（见登录流与 exchange 内注释）
function issueLoginCode(token, userId, pending = null) {
  const loginCode = crypto.randomBytes(24).toString('base64url');
  loginCodes.set(loginCode, { token, userId, pending, exp: Date.now() + LOGIN_CODE_TTL_MS });
  return loginCode;
}

// 知乎身份 → 用户名：取身份键的可安全展示部分并唯一化（全新建号与游客升级共用）
function pickZhihuUsername(identity) {
  const stem = identity.replace(/[^A-Za-z0-9]/g, '').slice(-8).toLowerCase() || 'user';
  let username = `zh_${stem}`;
  let n = 1;
  while (findUserByUsername(username)) {
    username = `zh_${stem}${n}`;
    n += 1;
  }
  return username;
}

// 游客账号原地升级为正式账号：user id 不变 → 计划/笔记/测验/经验等数据全部原样保留；
// 用户名换成 zh_ 前缀后 guest 标记随之消失（横幅、体验额度、限流桶全部切回正式账号规则）
function upgradeGuestAccount(guestRow, profile) {
  const username = pickZhihuUsername(profile.identity);
  upgradeGuestToReal(guestRow.id, { username, nickname: profile.name || '知乎用户' });
  console.log(`[oauth] 游客账号升级为正式账号：${guestRow.username} → ${username}（数据原样保留）`);
  return findUserById(guestRow.id);
}

// 归一化知乎绑定：身份键与 uid 只保留在 keepUserId 一行上，清掉其它所有行的绑定。
// 清理对象包括游客残留（旧缺陷把身份/uid 写进过游客账号），也包括旧绑定流缺陷散落到
// 正式账号上的 uid——uid 列没有任何唯一约束，不清就会形成「同一知乎 id 对应多行 users」。
// 必须先于 bindZhihuIdentity 调用：users.zhihu_identity 有部分唯一索引
function unbindZhihuFromOthers(profile, keepUserId) {
  const stale = new Map();
  for (const row of dbListUsersByOpenId(profile.uid)) {
    if (row.id !== keepUserId) stale.set(row.id, row);
  }
  const holder = findUserByIdentity(profile.identity);
  if (holder && holder.id !== keepUserId) stale.set(holder.id, holder);
  for (const row of stale.values()) {
    const kind = isGuestUser(row) ? '游客账号' : '账号';
    if (row.zhihu_identity) {
      bindZhihuIdentity(row.id, null);
      console.log(`[oauth] 解除${kind} ${row.username} 的知乎身份绑定（改归本次登录账号）`);
    }
    if (row.zhihu_open_id) {
      dbSetUserOpenId(row.id, null);
      console.log(`[oauth] 清除${kind} ${row.username} 的知乎 uid（改归本次登录账号）`);
    }
  }
}

// 登录流的指纹归纳：失败不阻塞登录（登录优先，指纹可后补/手工录入）；素材包同步留存供 Clarify 引用。
// 回调（目标账号已确定）与 login-exchange（待定码现场定目标）两条路径共用
async function loginFingerprint(accessToken, userId) {
  let fp = null;
  try {
    const raw = await fetchUserFingerprintRaw(accessToken);
    const out = await chatJSON({
      system: personaSystem('知识指纹分析师', '把用户授权拉取的知乎数据归纳成结构化知识指纹。只输出 json。'),
      user: fingerprintFromRawPrompt(raw),
      temperature: 0.3,
      timeoutMs: 120000
    });
    const normalized = normalizeFingerprint(out);
    if (normalized.domains.length > 0) {
      saveUserFingerprint(userId, 'oauth', normalized);
      fp = { source: 'oauth', status: 'ok', ...normalized, updatedAt: now() };
    }
    try {
      saveInterestMaterial(userId, extractInterestMaterial(raw));
    } catch (matErr) {
      console.warn('[oauth] 素材包留存失败（不影响登录）:', matErr?.message);
    }
  } catch (err) {
    console.warn('[oauth] 登录流指纹归纳失败（不影响登录）:', err?.message);
  }
  return fp;
}

// OAuth 回调：授权码换 token 后按发起模式分支——
//   登录流：/user 取稳定身份（hash_id/uid）→ 已有正式账号直接进入；某游客行持有则原地升级该游客（保数据）；
//           无人持有则发待定码，由 login-exchange 结合浏览器游客凭证决定升级发起游客或全新建号
//   绑定流：把知乎身份与指纹绑到当前登录账号（「我的」页发起）
async function oauthCallbackHandler(req, res, next) {
  // format=json → API 调用保持 JSON（测试/程序化）；默认浏览器导航 → 302 回前端页并带结果标记
  const wantsJson = String(req.query?.format || '') === 'json';
  let mode = ''; // 'login' | 'bind'（声明在 try 外：catch 的失败重定向需要按模式选择回跳页）
  try {
    if (!isOAuthConfigured()) {
      return res.json({ status: 'not_configured', message: '知乎 OAuth 尚未配置回调地址（ZHIHU_OAUTH_REDIRECT_URI），暂不能发起授权' });
    }
    // 官方实测（知乎 2077，references/oauth.md）：回调参数为 authorization_code（兼容 code），且可能不回传 state
    const code = String(req.query?.authorization_code || req.query?.code || '');
    const returnedState = req.query?.state ? String(req.query.state) : '';
    if (!code) throw new AIError('回调缺少授权码（authorization_code），请重新发起授权');

    // 模式与身份判定：state 回传则反查 user_flags 强校验；缺失（官方已知缺口）则用签名 cookie 主体
    let userId = '';
    let stateVerified = false;
    let returnTo = 'me'; // 授权成功后的回跳页（clarify/new-plan/onboarding/me）
    if (returnedState) {
      const flagRow = dbGetFlagByKey(`oauth_state:${returnedState}`);
      const parts = flagRow ? String(flagRow.value).split(':') : [];
      const owner = parts[0] || '';
      const savedAt = Number(parts[1]) || 0;
      returnTo = parts[2] || 'me';
      const fresh = Boolean(owner) && Date.now() - savedAt <= 10 * 60 * 1000;
      if (fresh && owner === 'LOGIN') {
        mode = 'login';
        stateVerified = true;
      } else if (fresh) {
        userId = owner;
        mode = 'bind';
        stateVerified = true;
      }
    }
    if (!mode) {
      const subject = readOAuthCookieSubject(req);
      if (subject.startsWith('L:')) mode = 'login';
      else if (subject) {
        userId = subject;
        mode = 'bind';
      }
    }
    if (!mode) {
      throw new AIError('无法确认授权发起者（回调未带 state 且会话 cookie 缺失/过期），请重新发起授权');
    }
    // state 未回传时从回跳 cookie 兜底（authorize 时随 Set-Cookie 一并种下，非敏感路由信息）
    if (returnTo === 'me') {
      const m = /(?:^|;\s*)zhidao_oauth_return=([^;]+)/.exec(req.headers.cookie || '');
      if (m) returnTo = decodeURIComponent(m[1]);
    }

    const tokenInfo = await exchangeCodeForToken(code);

    /* ---- 登录流：知乎身份 → 应用账号 ---- */
    if (mode === 'login') {
      const profile = await fetchOAuthUserProfile(tokenInfo.accessToken);
      // ① 已有正式账号持有该身份/uid → 直接进入（同一人再次登录）。
      //    游客行一律不算数：guest_ 是一次性体验账号，不能因为绑过同一身份就被登进去
      let user = findUserByIdentity(profile.identity);
      if (user && isGuestUser(user)) user = null;
      if (!user && profile.uid) user = dbListUsersByOpenId(profile.uid).find((row) => !isGuestUser(row)) || null;
      let pending = null;
      let fp = null;
      if (!user) {
        // ② 某游客行持有身份/uid → 该行必属同一知乎人（身份只会写给授权者本人）：
        //    原地升级该游客为正式账号，数据全部保留；旧缺陷产生的"身份绑在游客行"脏数据就此一并修复
        const guestHolder =
          findUserByIdentity(profile.identity) || dbListUsersByOpenId(profile.uid).find((row) => isGuestUser(row)) || null;
        if (guestHolder) {
          user = upgradeGuestAccount(guestHolder, profile);
        } else {
          // ③ 没有任何行持有该身份：目标待定。知乎回调是纯导航、看不到浏览器里的游客凭证，
          //    而"升级发起游客还是全新建号"要靠那个凭证判断 → 交给 login-exchange 终审
          pending = { profile, accessToken: tokenInfo.accessToken };
        }
      }
      if (user) {
        unbindZhihuFromOthers(profile, user.id); // 必须先于下面两行：zhihu_identity 有唯一索引，uid 无约束
        bindZhihuIdentity(user.id, profile.identity);
        if (profile.uid) dbSetUserOpenId(user.id, profile.uid);
        if (profile.avatarUrl) dbSetUserAvatar(user.id, profile.avatarUrl); // 知乎头像随登录刷新
        fp = await loginFingerprint(tokenInfo.accessToken, user.id);
      }
      const token = user ? issueToken(user.id) : null;
      const loginCode = issueLoginCode(token, user?.id || null, pending);
      if (wantsJson) {
        return res.json({ status: 'ok', mode: 'login', stateVerified, loginCode, fingerprint: fp, pending: Boolean(pending) });
      }
      return res.redirect(`/#/auth?zlogin=${loginCode}`);
    }

    /* ---- 绑定流：绑到当前登录账号（原「我的」页授权）---- */
    req.user = findUserById(userId);
    if (!req.user) throw new AIError('授权发起者不存在');
    // 顺带绑定知乎身份。身份已被其他账号持有时整单放弃（不抢绑、也绝不写 uid）：
    // 旧代码只拦身份、uid 却无条件落库，是「同一知乎 id 对应多行 users」的来源之一
    const profile = await fetchOAuthUserProfile(tokenInfo.accessToken).catch(() => null);
    if (profile) {
      if (profile.avatarUrl) dbSetUserAvatar(req.user.id, profile.avatarUrl); // 知乎头像随授权刷新
      const owner = findUserByIdentity(profile.identity);
      if (owner && owner.id !== req.user.id) {
        console.warn(`[oauth] 知乎身份已绑定其他账号（${owner.username}），本次不抢绑、不写 uid`);
      } else {
        unbindZhihuFromOthers(profile, req.user.id); // 清掉其它行的绑定（含正式账号散落的 uid 残留）后绑定
        bindZhihuIdentity(req.user.id, profile.identity);
        if (profile.uid) dbSetUserOpenId(req.user.id, profile.uid);
      }
    }
    const raw = await fetchUserFingerprintRaw(tokenInfo.accessToken);
    const out = await chatJSON({
      system: personaSystem('知识指纹分析师', '把用户授权拉取的知乎数据归纳成结构化知识指纹。只输出 json。'),
      user: fingerprintFromRawPrompt(raw),
      temperature: 0.3,
      timeoutMs: 120000
    });
    const fp = normalizeFingerprint(out);
    if (fp.domains.length === 0) throw new AIError('没能从授权数据里归纳出知识领域，请改用手动录入');
    saveUserFingerprint(req.user.id, 'oauth', fp);
    // 素材包同步留存（Clarify 层个性化候选的数据来源）
    try {
      saveInterestMaterial(req.user.id, extractInterestMaterial(raw));
    } catch (matErr) {
      console.warn('[oauth] 素材包留存失败（不影响授权）:', matErr?.message);
    }
    // 如实标记：stateVerified=false 表示本次授权未经 state 校验（官方协议现状），不能宣称生产级 CSRF 防护
    if (wantsJson) {
      return res.json({ status: 'ok', mode: 'bind', stateVerified, fingerprint: { source: 'oauth', status: 'ok', ...fp, updatedAt: now() } });
    }
    const RETURN_TO = { clarify: '/#/clarify', 'new-plan': '/#/new-plan', onboarding: '/#/home' };
    return res.redirect(`${RETURN_TO[returnTo] || '/#/me'}?oauth=success`);
  } catch (err) {
    if (err instanceof OAuthNotConfiguredError) {
      return res.json({ status: 'not_configured', message: '知乎 OAuth 尚未配置回调地址（ZHIHU_OAUTH_REDIRECT_URI），暂不能发起授权' });
    }
    if (!wantsJson) {
      // 登录流失败回登录页、绑定流失败回我的页（错误原因如实带到前端展示）
      const reason = encodeURIComponent(String(err?.message || '授权失败').slice(0, 80));
      const back = mode === 'login' ? '/#/auth' : '/#/me';
      return res.redirect(`${back}?oauth=error&reason=${reason}`);
    }
    next(err);
  }
}
router.get('/zhihu/oauth/callback', oauthCallbackHandler);
router.get('/auth/callback', oauthCallbackHandler);

// 登录流收尾：SPA 用一次性码换应用 token（公开路由；码 5 分钟/单次有效，token 不进 URL 与日志）。
// 待定码（回调时没有任何账号持有该知乎身份）在这里终审：回调看不到浏览器凭证、本路由看得到——
// 浏览器还带着游客 token → 该游客原地升级为正式账号（数据全保留）；否则全新建号
router.post('/zhihu/oauth/login-exchange', async (req, res, next) => {
  try {
    const loginCode = String(req.body?.code || '');
    const entry = loginCodes.get(loginCode);
    if (!entry || entry.exp < Date.now()) {
      loginCodes.delete(loginCode);
      throw new AIError('登录码无效或已过期，请重新使用知乎登录');
    }
    loginCodes.delete(loginCode);
    if (entry.userId) {
      const user = findUserById(entry.userId);
      if (!user) throw new AIError('账号不存在，请重新登录');
      return res.json({ token: entry.token, user: publicUser(user) });
    }
    const { profile, accessToken } = entry.pending || {};
    if (!profile) throw new AIError('登录码状态异常，请重新使用知乎登录');
    // 只认游客凭证：正式账号 token 不触发升级（正式用户的身份关联请走「我的」页绑定流）
    const bearer = resolveToken(extractToken(req));
    const guest = bearer && isGuestUser(bearer) ? findUserById(bearer.id) : null;
    let user;
    if (guest) {
      user = upgradeGuestAccount(guest, profile);
    } else {
      const username = pickZhihuUsername(profile.identity);
      user = createUser({
        username,
        password: crypto.randomBytes(18).toString('base64url'),
        nickname: profile.name || '知乎用户'
      });
      console.log(`[oauth] 知乎登录自动建号：${username}（identity 已绑定）`);
      ensureSamplePlan(user.id); // 知乎登录新账号同样注入示例计划
    }
    unbindZhihuFromOthers(profile, user.id); // 必须先于下面两行：zhihu_identity 有唯一索引，uid 无约束
    bindZhihuIdentity(user.id, profile.identity);
    if (profile.uid) dbSetUserOpenId(user.id, profile.uid);
    if (profile.avatarUrl) dbSetUserAvatar(user.id, profile.avatarUrl);
    const fingerprint = await loginFingerprint(accessToken, user.id);
    const token = issueToken(user.id);
    res.json({ token, user: publicUser(user), ...(fingerprint ? { fingerprint } : {}) });
  } catch (err) {
    next(err);
  }
});

// 断开 OAuth 授权：未配置时返回 not_configured；已配置时清空 oauth 指纹与绑定（manual 轨不受影响）
router.post('/zhihu/oauth/disconnect', (req, res) => {
  if (!isOAuthConfigured()) {
    return res.json({ status: 'not_configured', message: '知乎 OAuth 尚未配置回调地址（ZHIHU_OAUTH_REDIRECT_URI），暂不能发起授权' });
  }
  const fp = getFingerprint(req.user.id);
  if (fp?.source === 'oauth') removeFingerprint(req.user.id);
  dbSetUserOpenId(req.user.id, null);
  res.json({ status: 'ok' });
});

// 热榜探索：模糊方向 → 学习方向推荐卡片（知乎热榜 + 搜索，AI 策展，结果缓存 24h）
router.post('/inspire', async (req, res, next) => {
  try {
    const direction = String(req.body?.direction || '').trim();
    if (!direction) throw new AIError('请先输入你的模糊学习方向，如「想学点编程」');
    const out = await inspireDirections(direction);
    res.json({ direction, ...out });
  } catch (err) {
    next(err);
  }
});

// 答疑坊：已知学习上下文的轻量流式问答（不落库、不写掌握度、不干涉既定路径）
// 毕业旅行攻略：学习全流程完成后，把云游过的学习路线写成真实可出发的旅行路线（存进计划，可反复查看 / 重新生成）
router.post('/plan/travel', async (req, res, next) => {
  try {
    const session = req.session;
    const plan = requirePlan(session);
    if (!plan.route?.stations?.length) throw new AIError('请先生成学习路线，再让看山写毕业旅行攻略');
    const guide = await buildTravelGuide(plan, plan.route, req.user.id);
    plan.travel = { ...guide, generatedAt: now() };
    save(req);
    res.json({ travel: plan.travel });
  } catch (err) {
    next(err);
  }
});

// 答疑坊（流式）：默认快答；学生想改学习计划时，看山先说方案、再给 @@CHANGES@@ 变更集。
// 变更集先在路径副本上试跑，只把能生效的部分作为「方案」下发，学生确认后由前端调用 /plan/changes 落地
router.post('/tutor/ask/stream', async (req, res, next) => {
  sseInit(res);
  const send = (obj) => sseSend(res, obj);
  const wd = attachWatchdog(res);
  try {
    const question = String(req.body?.question || '').trim();
    if (!question) throw new AIError('问题不能为空');
    const history = (Array.isArray(req.body?.history) ? req.body.history : [])
      .filter((m) => m && m.role && m.content)
      .slice(-12)
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 400) }));
    const ctx = req.body?.context || {};
    const stageName = String(ctx.stageName || '').slice(0, 40);
    const topics = (Array.isArray(ctx.topics) ? ctx.topics : []).slice(0, 8).map((t) => String(t).slice(0, 30));
    const todos = (Array.isArray(ctx.todos) ? ctx.todos : []).slice(0, 8).map((t) => String(t).slice(0, 40));
    const planTitle = String(ctx.planTitle || '').slice(0, 24);
    const plan = req.session?.plan || null;
    // 计划轮廓以服务端数据为准（带真实 id），不信任客户端传来的 id
    const outline = plan?.stages
      ? plan.stages.map((s) => ({
          id: s.id,
          name: s.name,
          weeks: s.weeks,
          status: s.status,
          goal: String(s.goal || '').slice(0, 80),
          topics: (s.topics || []).map((t) => ({ id: t.id, name: t.name, hours: t.hours, mastery: t.mastery }))
        }))
      : [];

    // 找资料：命中求助意图就先代为检索知乎（走 zhihu_search 的 24h 缓存；普通快答不多花这次延迟）
    const wantsSearch =
      isZhihuConfigured() &&
      /(资料|资源|文献|书单|课程|教程|文章|视频|链接|搜(索|一?搜)|查(一)?下|找一?(些|下|个)|哪里有|有没有(好|值得|相关))/.test(question);
    const sources = [];
    if (wantsSearch) {
      send({ type: 'searching' });
      try {
        const qout = await chatJSON({
          system: personaSystem('检索词策划', '把学生的求助翻译成知乎站内检索词。只输出 json。'),
          user: tutorSearchQueriesPrompt({ question, stageName, goalText: String(ctx.goalText || '').slice(0, 120) }),
          temperature: 0.3,
          timeoutMs: 45000
        });
        let queries = (Array.isArray(qout.queries) ? qout.queries : []).map((s) => String(s || '').trim().slice(0, 40)).filter(Boolean).slice(0, 2);
        if (!queries.length) queries = [question.slice(0, 30)];
        const seen = new Set();
        for (const q of queries) {
          try {
            const out = await zhihuSearch(q, { count: 5 });
            for (const it of out.items) {
              const key = String(it.url || '').split('?')[0];
              if (!key || seen.has(key)) continue;
              seen.add(key);
              sources.push({ idx: sources.length + 1, title: it.title, url: it.url, summary: it.summary.slice(0, 120), votes: it.votes || 0, author: it.author || '' });
              if (sources.length >= 8) break;
            }
          } catch (err) {
            console.warn(`[tutor] 知乎检索失败（${q}）: ${err?.message || err}`);
          }
          if (sources.length >= 8) break;
        }
      } catch (err) {
        console.warn(`[tutor] 检索词生成失败: ${err?.message || err}`);
      }
      if (sources.length) send({ type: 'sources', items: sources });
    }

    send({ type: 'start' });
    const system = personaSystem(
      '答疑坊助教',
      tutorTaskPrompt({ planTitle, goalText: String(ctx.goalText || '').slice(0, 120), stageName, topics, todos, outline })
    );
    // 找资料：把检索到的真实内容附在消息里（编号与已下发的 sources 事件一致）
    const searchBlock = sources.length
      ? `\n\n【系统已代你检索到的知乎内容（真实结果，可放心引用）】\n${sources.map((s) => `[${s.idx}] ${s.title}｜赞同 ${s.votes}｜${s.summary}`).join('\n')}\n推荐时直接标编号（如「[1] xxx」），每条一两句说清它讲什么、适不适合学生现在的阶段；只能推荐上面列出的条目，绝不编造编号之外的内容；与问题无关的可以不引用。`
      : wantsSearch
        ? '\n\n【检索结果】这次没有检到可用的知乎内容。如实告诉学生，并给他 2~3 个适合自己去知乎搜的关键词；不要编造任何链接。'
        : '';
    const user = history.length
      ? `【最近的问答记录】\n${JSON.stringify(history)}\n\n【学生的提问】${question}${searchBlock}`
      : `${question}${searchBlock}`;

    let full = '';
    await chatStream({
      system,
      user,
      temperature: 0.5,
      timeoutMs: 90000,
      onText: (t) => {
        full = t;
        wd.tick();
        send({ type: 'delta', text: stripTrailingMarker(splitStreamOutput(t, '@@CHANGES@@').text, '@@CHANGES@@') });
      }
    });

    // 方案：标记后的 json → 副本试跑，逐条校验 id；无效的只报告原因不下发
    const { raw } = splitStreamOutput(full, '@@CHANGES@@');
    if (raw && plan) {
      try {
        const out = parseJsonLoose(raw);
        const changes = (Array.isArray(out?.changes) ? out.changes : []).slice(0, 8);
        const { skipped } = applyChanges({ stages: structuredClone(plan.stages) }, changes);
        const bad = new Set(skipped.map((s) => s.index));
        const valid = changes.filter((_, i) => !bad.has(i));
        send({
          type: 'proposal',
          summary: String(out?.summary || '').slice(0, 300),
          changes: valid,
          items: valid.map((c) => describeChange(plan, c)).filter(Boolean),
          skipped: skipped.map((s) => s.reason)
        });
      } catch {
        /* 方案没生成成功：只回文本 */
      }
    }
    send({ type: 'done' });
    res.end();
  } catch (err) {
    send({ type: 'error', message: err?.message || 'AI 请求失败' });
    res.end();
  }
});

/* ---------------- 相册：地图打卡照片（旅程记忆跨计划保留） ---------------- */

const ALBUM_IMAGE_RE = /^data:image\/(jpeg|png);base64,/;

router.get('/album', (req, res) => {
  // 无计划账号（如知乎登录新用户）也能打开相册：照片跨计划保留，按用户维度读取
  res.json({ photos: listAlbumPhotos(req.user.id) });
});

router.post('/album', (req, res) => {
  const session = req.session;
  requirePlan(session);
  const { title, memo, season, image } = req.body || {};
  if (typeof image !== 'string' || !ALBUM_IMAGE_RE.test(image)) {
    throw new AIError('照片格式不正确（需要 base64 图片）');
  }
  if (image.length > 500 * 1024) throw new AIError('照片太大，请重拍一张');
  const photo = {
    id: `ph${Date.now()}${Math.floor(Math.random() * 1000)}`,
    userId: session.userId,
    planId: session.id,
    title: String(title || '').slice(0, 80),
    memo: String(memo || '').slice(0, 160),
    season: String(season || '').slice(0, 8),
    image,
    createdAt: now()
  };
  insertAlbumPhoto(photo);
  res.json({ ok: true, photo });
});

router.delete('/album/:photoId', (req, res) => {
  dbDeleteAlbumPhoto(req.session.userId, req.params.photoId);
  res.json({ ok: true });
});

router.use((err, req, res, next) => {
  const status = err instanceof AIError || err instanceof AuthError ? 400 : 500;
  console.error(`[API] ${req.method} ${req.path} 失败:`, err?.message || err);
  res.status(status).json({ error: err?.message || '服务器内部错误' });
});

export default router;
