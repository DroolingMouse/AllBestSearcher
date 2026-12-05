// 知乎开放平台集成：知乎搜索 + 全网搜索 + 问题发现 + 问题下回答摘要 + 知乎直答
// （Bearer Access Secret + 秒级时间戳）
// SQLite 24h 缓存（赛事要求：缓存与请求去重）；限流/额度耗尽时回退过期缓存并标记降级
// 接口契约来源：知乎开放平台 HTTP API 文档（skill references/http-api.md）
import crypto from 'node:crypto';
import { getSearchCache, setSearchCache } from './store.js';

const ZHIHU_SEARCH_URL = 'https://developer.zhihu.com/api/v1/content/zhihu_search';
const GLOBAL_SEARCH_URL = 'https://developer.zhihu.com/api/v1/content/global_search';
const QUOTA_URL = 'https://developer.zhihu.com/api/v1/quota';
const QUESTION_REC_URL = 'https://developer.zhihu.com/api/v1/user/question_recommendations';
const HOT_LIST_URL = 'https://developer.zhihu.com/api/v1/content/hot_list';
const QUESTION_ANSWERS_URL = 'https://developer.zhihu.com/api/v1/content/question_answers';
const ZHIDA_URL = 'https://developer.zhihu.com/v1/chat/completions';
const SECRET = process.env.ZHIHU_ACCESS_SECRET || '';
const CACHE_TTL_MS = 24 * 3600 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
// 知乎直答模型档位：zhida-fast-1p5 / zhida-thinking-1p5 / zhida-agent（后者不保证多轮上下文）。
// 第二裁判默认用 thinking 档：实测 fast 档对同一份输入的评分波动可达 10 分，裁判角色要的是稳
const ZHIDA_MODEL = process.env.ZHIDA_MODEL || 'zhida-thinking-1p5';
const ZHIHU_URL_RE = /^https?:\/\/(?:www\.)?zhihu\.com\//;

export class ZhihuError extends Error {
  constructor(message, code = 0) {
    super(message);
    this.name = 'ZhihuError';
    this.code = code;
  }
}

export function isZhihuConfigured() {
  return Boolean(SECRET);
}

/* ---------------- 底层请求 ---------------- */

// GET 请求：Bearer 鉴权 + 秒级时间戳；返回 Data；业务错误抛 ZhihuError（携带 Code）。
// oauthToken 为可选参数：查授权用户数据时需额外携带 OAuth token 头（X-OAuth-Token），
// 与查自己账号的 Access Secret 是两套凭证——双凭证模型已由官方 v0.8.0 文档确认
// （zhihu-cli skill references/oauth.md / hackathon-oauth.md；见 server/zhihu-oauth.js）。
// 请求头名称 X-OAuth-Token 为官方确认值，非占位。
export async function zhihuGet(url, params, timeoutMs = REQUEST_TIMEOUT_MS, oauthToken = '') {
  if (!SECRET) throw new ZhihuError('未配置 ZHIHU_ACCESS_SECRET', -1);
  const qs = new URLSearchParams(params).toString();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}?${qs}`, {
      headers: {
        Authorization: `Bearer ${SECRET}`,
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
        'Content-Type': 'application/json',
        ...(oauthToken ? { 'X-OAuth-Token': oauthToken } : {})
      },
      signal: ctrl.signal
    });
    if (!res.ok) {
      throw new ZhihuError(`知乎开放平台请求失败（HTTP ${res.status}）`, res.status);
    }
    const data = await res.json();
    if (data?.Code !== 0) {
      const messages = {
        10001: '知乎接口参数错误',
        20001: '知乎接口鉴权失败，请检查 ZHIHU_ACCESS_SECRET',
        30001: '知乎接口触发频率或额度限制',
        90001: '知乎接口内部错误'
      };
      throw new ZhihuError(messages[data.Code] || `知乎接口错误（Code ${data.Code}）`, data.Code);
    }
    return data.Data;
  } catch (err) {
    if (err?.name === 'AbortError') throw new ZhihuError('知乎接口请求超时');
    if (err instanceof ZhihuError) throw err;
    throw new ZhihuError(`知乎接口请求异常：${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 结果归一化 ---------------- */

const AUTHORITY_LABEL = { 3: '高权威', 4: '超高权威' };

// 平台返回的摘要含 <em> 高亮标签：剥掉标签只留纯文本（前端渲染前还会 esc 转义）
function stripEm(text) {
  return String(text || '').replace(/<\/?em>/g, '');
}

// 归一到问题页链接：搜索结果多为回答页（/question/<qid>/answer/<aid>?utm…），
// 以答代考要答的是问题本身，回答摘要接口也只接受 /question/<qid> 形式；不是问题链接返回空串
export function canonicalQuestionUrl(url) {
  const m = /zhihu\.com\/question\/(\d+)/.exec(String(url || ''));
  return m ? `https://www.zhihu.com/question/${m[1]}` : '';
}

function normalizeItem(item, source) {
  if (!item?.Title || !item?.Url) return null;
  return {
    title: String(item.Title).slice(0, 120),
    contentType: String(item.ContentType || '').slice(0, 20),
    url: String(item.Url),
    author: String(item.AuthorName || '知乎用户').slice(0, 40),
    badgeText: String(item.AuthorBadgeText || '').slice(0, 60),
    votes: Number(item.VoteUpCount) || 0,
    comments: Number(item.CommentCount) || 0,
    authority: String(item.AuthorityLevel || ''),
    authorityLabel: AUTHORITY_LABEL[String(item.AuthorityLevel)] || '',
    summary: stripEm(item.ContentText).slice(0, 300),
    source
  };
}

function normalizeItems(items, source) {
  return (Array.isArray(items) ? items : [])
    .map((it) => normalizeItem(it, source))
    .filter(Boolean)
    .slice(0, 8);
}

/* ---------------- 缓存 ---------------- */

function cacheKey(api, query, opts) {
  return crypto
    .createHash('sha1')
    .update(JSON.stringify({ api, query, ...opts }))
    .digest('hex');
}

// 查缓存：fresh（24h 内）/ stale（过期，可作降级回退）/ null
function readCache(key) {
  const row = getSearchCache(key);
  if (!row) return null;
  const age = Date.now() - row.created_at;
  return { payload: row.payload, fresh: age < CACHE_TTL_MS, ageMs: age };
}

/* ---------------- 搜索入口（带缓存与降级） ---------------- */

// 统一封装：命中 24h 内缓存直接返回；请求失败（含 30001 限流/额度耗尽）时回退过期缓存
async function cachedSearch(url, apiName, source, query, opts) {
  const q = String(query || '').trim();
  if (!q) throw new ZhihuError('搜索关键词不能为空');
  const key = cacheKey(apiName, q, opts);

  const cached = readCache(key);
  if (cached?.fresh) {
    return { status: 'ok', items: JSON.parse(cached.payload), cachedAt: cached.ageMs, source };
  }
  if (!isZhihuConfigured()) {
    if (cached) return { status: 'degraded', items: JSON.parse(cached.payload), cachedAt: cached.ageMs, source };
    return { status: 'unconfigured', items: [], cachedAt: null, source };
  }

  try {
    const data = await zhihuGet(url, {
      Query: q,
      Count: String(opts.count),
      ...(opts.filter ? { Filter: opts.filter } : {}),
      ...(opts.searchDb ? { SearchDB: opts.searchDb } : {})
    });
    const items = normalizeItems(data?.Items, source);
    setSearchCache(key, JSON.stringify(items));
    return { status: 'ok', items, cachedAt: 0, source };
  } catch (err) {
    // 限流/额度耗尽（30001）或其他失败：有过期缓存则降级返回，否则如实上报
    if (cached) {
      console.warn(`[zhihu] ${apiName} 请求失败，回退缓存（${Math.round(cached.ageMs / 3600000)}h 前）: ${err.message}`);
      return { status: 'degraded', items: JSON.parse(cached.payload), cachedAt: cached.ageMs, source };
    }
    throw err;
  }
}

// 知乎站内搜索：Count 上限 10，无翻页（HasMore 恒为 false）
export function zhihuSearch(query, { count = 5 } = {}) {
  return cachedSearch(ZHIHU_SEARCH_URL, 'zhihu_search', 'zhihu', query, {
    count: Math.min(10, Math.max(1, Math.round(Number(count) || 5)))
  });
}

// 全网搜索：Count 上限 20，支持 Filter（host/publish_time）与 SearchDB（all/realtime/static）
export function globalSearch(query, { count = 5, filter = '', searchDb = '' } = {}) {
  return cachedSearch(GLOBAL_SEARCH_URL, 'global_search', 'global', query, {
    count: Math.min(20, Math.max(1, Math.round(Number(count) || 5))),
    filter: String(filter || ''),
    searchDb: String(searchDb || '')
  });
}

// 问题发现（主题模式）：返回适合回答的知乎问题（Title+Url），走 question_discovery 额度；带缓存降级
export function questionRecommend(query, { count = 10 } = {}) {
  return cachedSearch(QUESTION_REC_URL, 'question_recommendations', 'question_rec', query, {
    count: Math.min(20, Math.max(1, Math.round(Number(count) || 10)))
  });
}

// 热榜：Limit 参数（非 Count）单独封装，走缓存与降级；返回 {title, url, summary, source:'hot'}
export async function hotList(limit = 15) {
  const n = Math.min(30, Math.max(1, Math.round(Number(limit) || 15)));
  const key = `hot_list:${n}`;
  const cached = readCache(key);
  if (cached?.fresh) return { status: 'ok', items: JSON.parse(cached.payload), cachedAt: cached.ageMs };
  if (!isZhihuConfigured()) {
    if (cached) return { status: 'degraded', items: JSON.parse(cached.payload), cachedAt: cached.ageMs };
    return { status: 'unconfigured', items: [], cachedAt: null };
  }
  try {
    const data = await zhihuGet(HOT_LIST_URL, { Limit: String(n) });
    const items = (Array.isArray(data?.Items) ? data.Items : [])
      .map((it) => ({
        title: String(it.Title || '').slice(0, 100),
        url: String(it.Url || ''),
        summary: String(it.Summary || '').slice(0, 200),
        source: 'hot'
      }))
      .filter((it) => it.title && it.url);
    setSearchCache(key, JSON.stringify(items));
    return { status: 'ok', items, cachedAt: 0 };
  } catch (err) {
    if (cached) {
      console.warn(`[zhihu] hot_list 请求失败，回退缓存: ${err.message}`);
      return { status: 'degraded', items: JSON.parse(cached.payload), cachedAt: cached.ageMs };
    }
    throw err;
  }
}

/* ---------------- 问题下的回答摘要（以答代考的社区参考） ---------------- */

// 与问题推荐共用 question_discovery 额度（每日 100），按问题 URL 缓存 24h。
// 只作评分参考，任何失败都不抛出——拿不到参考时评分照常进行，状态如实返回（unavailable/empty）
export async function questionAnswers(questionUrl, { limit = 10, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const qUrl = canonicalQuestionUrl(questionUrl);
  if (!qUrl) return { status: 'unavailable', items: [], total: 0, cachedAt: null, message: '不是知乎问题页链接' };
  const n = Math.min(50, Math.max(1, Math.round(Number(limit) || 10)));
  const key = `question_answers:${qUrl}`;
  const cached = readCache(key);
  const fromCache = (status) => {
    const payload = JSON.parse(cached.payload);
    return {
      status: payload.items.length ? status : status === 'ok' ? 'empty' : 'degraded',
      items: payload.items,
      total: payload.items.length,
      cachedAt: cached.ageMs
    };
  };
  if (cached?.fresh) return fromCache('ok');
  if (!isZhihuConfigured()) {
    if (cached) return fromCache('degraded');
    return { status: 'unconfigured', items: [], total: 0, cachedAt: null };
  }
  try {
    const data = await zhihuGet(QUESTION_ANSWERS_URL, { QuestionUrl: qUrl, Offset: '0', Limit: String(n) }, timeoutMs);
    // 只保留带摘要且落在新知乎域名的回答；摘要含 <em> 时一并剥离
    const items = (Array.isArray(data?.Items) ? data.Items : [])
      .map((it) => ({
        contentType: String(it.ContentType || '').slice(0, 20),
        url: String(it.Url || ''),
        summary: stripEm(it.Summary).slice(0, 400)
      }))
      .filter((it) => it.summary && ZHIHU_URL_RE.test(it.url));
    const total = Math.max(Number(data?.Paging?.Totals) || 0, items.length);
    setSearchCache(key, JSON.stringify({ items, total }));
    return { status: items.length ? 'ok' : 'empty', items, total, cachedAt: 0 };
  } catch (err) {
    if (cached) {
      console.warn(`[zhihu] question_answers 请求失败，回退缓存（${Math.round(cached.ageMs / 3600000)}h 前）: ${err.message}`);
      return fromCache('degraded');
    }
    // 多为选题阶段并发检索触发的 30001 限流：不重试（遵守官方频次要求），留日志便于排查
    console.warn(`[zhihu] question_answers 请求失败，本次评分不带社区参考: ${err.message}`);
    return { status: 'unavailable', items: [], total: 0, cachedAt: null, message: err?.message || '' };
  }
}

/* ---------------- 知乎直答（OpenAI 兼容，用于第二裁判） ---------------- */

// 官方仅保证 model / messages / stream 三个字段：没有 JSON mode、不能设温度，
// 结构化输出靠提示词约束 + 调用方 parseJsonLoose 宽松解析
export async function zhidaChat({ system, user, model = ZHIDA_MODEL, timeoutMs = 60000 }) {
  if (!SECRET) throw new ZhihuError('未配置 ZHIHU_ACCESS_SECRET', -1);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(ZHIDA_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SECRET}`,
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        stream: false
      }),
      signal: ctrl.signal
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      // 只带错误码不带响应体，避免把服务端回显的敏感内容写进日志
      const code = data?.error?.code ? `：${data.error.code}` : '';
      throw new ZhihuError(`知乎直答请求失败（HTTP ${res.status}）${code}`, res.status);
    }
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new ZhihuError('知乎直答返回内容为空');
    return { content, model: String(data.model || model) };
  } catch (err) {
    if (err?.name === 'AbortError') throw new ZhihuError('知乎直答请求超时');
    if (err instanceof ZhihuError) throw err;
    throw new ZhihuError(`知乎直答请求异常：${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 额度查询 ---------------- */

// 项目在用的全部开放平台额度组：搜索两族 + 问题发现（真题选题/回答摘要共用）+ 热榜 + 知乎直答。
// 后三组有额度查询接口实测记录（docs/产品说明计划书.md §额度），但为防接口扩参异常，整单失败时回退只查搜索两族。
const QUOTA_API_IDS = 'zhihu_search,global_search,question_discovery,hot_list,zhida_openai';
const QUOTA_API_IDS_SAFE = 'zhihu_search,global_search';

// 查询全部在用能力的剩余额度；未配置密钥返回 null；查询本身不消耗业务额度
export async function zhihuQuota() {
  if (!isZhihuConfigured()) return null;
  let data;
  try {
    data = await zhihuGet(QUOTA_URL, { APIIDs: QUOTA_API_IDS });
  } catch {
    // 扩参被接口拒绝（如不认识的 APIID 整单报错）时回退到历史行为，保住悬浮球可用性
    data = await zhihuGet(QUOTA_URL, { APIIDs: QUOTA_API_IDS_SAFE });
  }
  return (Array.isArray(data) ? data : []).map((it) => ({
    apiId: it.APIID,
    apiName: it.APIName,
    total: it.TotalQuota,
    used: it.TotalUsed,
    remaining: it.RemainingQuota
  }));
}
