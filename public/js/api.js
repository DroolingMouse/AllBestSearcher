// 后端 API 封装：自动携带登录 Token 与活动计划 ID；401 时清除凭证并跳转登录页；
// streamApi：POST SSE 流式消费（诊断/测验聊天/规划/调整实时输出）
const TOKEN_KEY = 'zhidao_token';
const PLAN_KEY = 'zhidao_plan';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getActivePlanId() {
  return localStorage.getItem(PLAN_KEY) || '';
}

export function setActivePlanId(id) {
  if (id) localStorage.setItem(PLAN_KEY, id);
  else localStorage.removeItem(PLAN_KEY);
}

async function request(path, options = {}) {
  const token = getToken();
  const planId = getActivePlanId();
  const res = await fetch(`/api${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(planId ? { 'X-Plan-Id': planId } : {})
    },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* 忽略 */
  }
  if (!res.ok) {
    // 错误对象带上服务端返回体（如校验问题列表 issues），供调用方展示细节
    const fail = (msg) => {
      const err = new Error(msg);
      err.data = data;
      return err;
    };
    // 登录失效：清除本地凭证，回到登录页
    if (res.status === 401 && !path.startsWith('/auth/')) {
      setToken('');
      if (!location.hash.startsWith('#/auth')) location.hash = '#/auth';
      throw fail(data?.error || '登录已过期，请重新登录');
    }
    throw fail(data?.error || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

// POST SSE 流式请求：onEvent 收到 {type:'start'|'delta'|'done'|'plan'|'error', ...}
export async function streamApi(path, body, onEvent) {
  const token = getToken();
  const planId = getActivePlanId();
  const res = await fetch(`/api${path}`, {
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
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* 忽略 */
    }
    if (res.status === 401) {
      setToken('');
      if (!location.hash.startsWith('#/auth')) location.hash = '#/auth';
    }
    throw new Error(data?.error || `请求失败（HTTP ${res.status}）`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 2);
      if (line.startsWith('data:')) {
        try {
          onEvent(JSON.parse(line.slice(5).trim()));
        } catch {
          /* 跳过坏帧 */
        }
      }
    }
  }
}

export const api = {
  state: () => request('/state'),
  plans: () => request('/plans'),
  createPlan: (body) => request('/plans', { method: 'POST', body }),
  deletePlan: (planId) => request(`/plans/${planId}`, { method: 'DELETE' }),
  reset: () => request('/session/reset', { method: 'POST' }),
  diagnosisMessage: (text) => request('/diagnosis/message', { method: 'POST', body: { text } }),
  diagnosisFinish: () => request('/diagnosis/finish', { method: 'POST' }),
  generatePlan: () => request('/plan/generate', { method: 'POST' }),
  openStage: (stageId) => request('/stages/open', { method: 'POST', body: { stageId } }),
  saveNotes: (stageId, raw) => request('/notes/save', { method: 'POST', body: { stageId, raw } }),
  organizeNotes: (stageId) => request('/notes/organize', { method: 'POST', body: { stageId } }),
  detectGaps: (stageId) => request('/notes/gaps', { method: 'POST', body: { stageId } }),
  zhihuRelated: (stageId) => request('/zhihu/related', { method: 'POST', body: { stageId } }),
  zhihuQuota: () => request('/zhihu/quota'),
  guestBudget: () => request('/auth/guest-budget'),
  quizStart: (stageId, mode, extra = {}) => request('/quiz/start', { method: 'POST', body: { stageId, mode, ...extra } }),
  quizSwap: (stageId, qid) => request('/quiz/swap', { method: 'POST', body: { stageId, ...(qid ? { qid } : {}) } }),
  quizRecommendConfig: (stageId) => request('/quiz/recommend-config', { method: 'POST', body: { stageId } }),
  quizRealPick: (stageId, index) => request('/quiz/real/pick', { method: 'POST', body: { stageId, index } }),
  quizRealGrade: (stageId, answer, quizId) => request('/quiz/real/grade', { method: 'POST', body: { stageId, answer, quizId } }),
  quizChat: (stageId, text) => request('/quiz/chat', { method: 'POST', body: { stageId, text } }),
  quizSubmit: (stageId, answers) => request('/quiz/submit', { method: 'POST', body: { stageId, answers } }),
  adjustPlan: () => request('/plan/adjust', { method: 'POST' }),
  review: (stageId) => request('/review', { method: 'POST', body: { stageId } }),
  inspire: (direction) => request('/inspire', { method: 'POST', body: { direction } }),
  addExperience: (body) => request('/experiences', { method: 'POST', body }),
  deleteExperience: (expId) => request(`/experiences/${encodeURIComponent(expId)}`, { method: 'DELETE' }),
  manualEdit: (body) => request('/plan/manual-edit', { method: 'POST', body }),
  planRoute: (province) => request('/plan/route', { method: 'POST', body: { province } }),
  // 自主编辑：整份草稿保存 / 变更集落地（答疑坊方案确认后）/ 看山推荐候选知识点
  planEdit: (stages) => request('/plan/edit', { method: 'POST', body: { stages } }),
  planChanges: (changes, source = 'manual') => request('/plan/changes', { method: 'POST', body: { changes, source } }),
  suggestTopics: (body) => request('/plan/suggest-topics', { method: 'POST', body }),
  setOnboarded: () => request('/me/onboarding', { method: 'POST', body: {} }),
  planTravel: () => request('/plan/travel', { method: 'POST', body: {} }),
  // 知识指纹（manual 轨）与知乎 OAuth 状态（3.0 双轨）：未授权时 oauth 路由返回 not_configured
  myFingerprint: () => request('/me/fingerprint'),
  saveFingerprint: (body) => request('/me/fingerprint', { method: 'POST', body }),
  deleteFingerprint: () => request('/me/fingerprint', { method: 'DELETE' }),
  oauthAuthorize: (returnTo = '') => request(`/zhihu/oauth/authorize${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`),
  oauthDisconnect: () => request('/zhihu/oauth/disconnect', { method: 'POST', body: {} }),
  // GCS 门控 + Clarify 层（对话式方向搜索）
  plansGate: (goal) => request('/plans/gate', { method: 'POST', body: { goal } }),
  clarifyNext: (input = '') => request('/clarify/next', { method: 'POST', body: { input } }),
  // 「使用知乎账号登录」（登录页主推，公开路由）：发起授权 / 公开状态 / 一次性码换应用 token
  oauthStatus: () => request('/zhihu/oauth/status'),
  zhihuLoginAuthorize: () => request('/zhihu/oauth/authorize'),
  oauthLoginExchange: (code) => request('/zhihu/oauth/login-exchange', { method: 'POST', body: { code } }),
  // 学习地图站台知乎内容（P1-5：真实地名 + 知识点检索）
  mapStation: (stageId) => request('/plan/map-station', { method: 'POST', body: { stageId } }),
  albumList: () => request('/album'),
  albumSave: (body) => request('/album', { method: 'POST', body }),
  albumDelete: (photoId) => request(`/album/${encodeURIComponent(photoId)}`, { method: 'DELETE' })
};

export const authApi = {
  // 免登录体验：服务端即时建一个隔离的游客账号并注入示例计划（评审/路演用，无需注册）
  guest: () => request('/auth/guest', { method: 'POST', body: {} }),
  register: (body) => request('/auth/register', { method: 'POST', body }),
  login: (body) => request('/auth/login', { method: 'POST', body }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  me: () => request('/auth/me')
};
