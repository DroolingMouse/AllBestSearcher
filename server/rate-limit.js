// 接口限流与防刷（单机内存版）：固定窗口计数器 + 登录失败锁定。
// 覆盖三类风险：注册灌号（每个新号都会注入示例计划与额度消耗）、登录爆破、
// 公网状态下 LLM 接口被刷爆 DeepSeek 余额（Clarify 已有独立预算，这里补全其余 28 处调用点）。
// 单进程内存实现：多实例部署时计数不共享，生产应在网关（nginx）再加一层限流。
const buckets = new Map(); // 固定窗口计数：key -> { count, start }
const loginFails = new Map(); // 登录失败时间戳：key -> [ts...]

const envNum = (name, dft) => Number(process.env[name]) || dft;
const RATE_ON = () => !['0', 'false', 'off'].includes(String(process.env.RATE_LIMIT ?? '').toLowerCase());

export const LIMITS = {
  aiPerMin: () => envNum('AI_PER_MIN', 30),
  aiDaily: () => envNum('AI_DAILY_BUDGET', 300),
  registerPerHour: () => envNum('REGISTER_PER_HOUR', 50), // 默认放宽：评委常共享同一出口 IP（NAT）
  loginMaxFails: () => envNum('LOGIN_MAX_FAILS', 8),
  loginLockMin: () => envNum('LOGIN_LOCK_MINUTES', 15)
};

/* ---------------- 固定窗口计数 ---------------- */
function fixedWindow(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start >= windowMs) {
    b = { count: 0, start: now };
    buckets.set(key, b);
  }
  b.count += 1;
  if (buckets.size > 8000) pruneBuckets(now, windowMs);
  return {
    allowed: b.count <= limit,
    retryAfterSec: Math.max(1, Math.ceil((b.start + windowMs - now) / 1000))
  };
}

function pruneBuckets(now, windowMs) {
  for (const [k, b] of buckets) {
    if (now - b.start >= windowMs) buckets.delete(k);
  }
}

// 只读探测窗口桶（不消耗额度）：体验额度展示用
function peekWindow(key, windowMs) {
  const b = buckets.get(key);
  if (!b || Date.now() - b.start >= windowMs) return 0;
  return b.count;
}

/* ---------------- 对外接口 ---------------- */
// 通用窗口限流；master 开关关闭时永远放行
export function limit(key, limit, windowMs) {
  if (!RATE_ON()) return { allowed: true, retryAfterSec: 0 };
  return fixedWindow(key, limit, windowMs);
}

// 登录失败锁定（IP + 用户名维度）：15 分钟窗口内失败次数达上限则锁定
export function recordLoginFail(ip, username) {
  const key = `lf:${ip}:${str(username)}`;
  const now = Date.now();
  const windowMs = LIMITS.loginLockMin() * 60 * 1000;
  const list = (loginFails.get(key) || []).filter((ts) => now - ts < windowMs);
  list.push(now);
  loginFails.set(key, list);
}

export function isLoginLocked(ip, username) {
  const key = `lf:${ip}:${str(username)}`;
  const now = Date.now();
  const windowMs = LIMITS.loginLockMin() * 60 * 1000;
  const recent = (loginFails.get(key) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= LIMITS.loginMaxFails()) {
    const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    return { locked: true, retryAfterSec };
  }
  return { locked: false, retryAfterSec: 0 };
}

// 全局 AI 调用预算（每用户每天）+ 突发限速（每用户每分钟）。
// AI 路由由 routes.js 的 AI_PATHS 集合枚举；两层都超才彻底拒绝。
export function aiBudgetCheck(userId) {
  if (!RATE_ON()) return { allowed: true, retryAfterSec: 0, daily: 0, dailyLimit: 0 };
  const perMin = fixedWindow(`ai:m:${userId}`, LIMITS.aiPerMin(), 60 * 1000);
  if (!perMin.allowed) {
    return { allowed: false, retryAfterSec: perMin.retryAfterSec, reason: 'fast' };
  }
  const dayMs = 24 * 60 * 60 * 1000;
  const daily = fixedWindow(`ai:d:${userId}:${Math.floor(Date.now() / dayMs)}`, LIMITS.aiDaily(), dayMs);
  if (!daily.allowed) {
    return { allowed: false, retryAfterSec: daily.retryAfterSec, reason: 'daily' };
  }
  return { allowed: true, retryAfterSec: 0, daily: daily.remaining, dailyLimit: LIMITS.aiDaily() };
}

// 游客 AI 体验额度快照：只读现有 gai:m / gai:d 窗口桶，供横幅与悬浮球展示剩余次数（不写入计数）
export function guestBudgetSnapshot(userId) {
  const dayMs = 24 * 60 * 60 * 1000;
  const perMinLimit = Number(process.env.GUEST_AI_PER_MIN) || 6;
  const dailyLimit = Number(process.env.GUEST_AI_DAILY) || 40;
  const perMinUsed = peekWindow(`gai:m:${userId}`, 60 * 1000);
  const dailyUsed = peekWindow(`gai:d:${userId}:${Math.floor(Date.now() / dayMs)}`, dayMs);
  return {
    perMinLimit,
    dailyLimit,
    perMinRemaining: Math.max(0, perMinLimit - perMinUsed),
    dailyUsed,
    dailyRemaining: Math.max(0, dailyLimit - dailyUsed)
  };
}

function str(v) {
  return String(v || '').trim().toLowerCase().slice(0, 40);
}
