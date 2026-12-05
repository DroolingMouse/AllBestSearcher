// 知乎 OAuth 授权（双轨设计的「生产侧」，2026-12-05 已按官方 v0.8.0 协议接入）。
// 协议来源：官方 zhihu-cli Skill v0.8.0 references/oauth.md 与 references/hackathon-oauth.md
// （SHA-256 46ec65f8…25bea，已按快照规程核对来源与校验值），并与官方 hello-world 参考实现
// （zhihu-hackathon skill assets/hello-world-oauth/lib/oauth.mjs）逐项对照。
//
// 已确认的协议事实（2026-05-14 知乎 2077 项目线上实测，官方文档记录）：
//   - 授权端点  GET  https://openapi.zhihu.com/authorize  参数：redirect_uri / app_id / response_type=code（无 scope、无 PKCE）
//   - 回调参数实测为 authorization_code（兼容 code）；实测【不回传 state】
//   - Token 端点  POST https://openapi.zhihu.com/access_token  表单：app_id / app_key / grant_type=authorization_code / redirect_uri / code
//   - Token 响应 { access_token, token_type, expires_in }，无 refresh token；业务字段 code:20000 表示成功
//   - 用户数据列表接口（developer.zhihu.com/api/v1/user/*）双凭证：
//       Authorization: Bearer <开放平台 Access Secret> + X-OAuth-Token: <OAuth access_token> + X-Request-Timestamp
//   - 授权用户基础信息 GET https://openapi.zhihu.com/user 仅用 Bearer <OAuth access_token>（不带 Access Secret）
// 已知缺口（黑客松联调基线，非生产登录方案）：回调可能不返 state（无法宣称标准 CSRF 防护）、
// 无 scope / PKCE / refresh / 撤销 / 解绑协议。详见 docs/OAuth接入清单.md。
// 下游功能只通过 fingerprint.js 的 getFingerprint() 消费指纹，不直接 import 本文件。
import crypto from 'node:crypto';
import { AIError } from './deepseek.js';
import { zhihuGet } from './zhihu.js';

const APP_ID = process.env.ZHIHU_OAUTH_APP_ID || '';
const APP_KEY = process.env.ZHIHU_OAUTH_APP_KEY || '';
const REDIRECT_URI = process.env.ZHIHU_OAUTH_REDIRECT_URI || '';

// 官方端点（references/oauth.md 2026-07-22 整理 / 2026-09-09 黑客松补充合入）
const AUTHORIZE_URL = 'https://openapi.zhihu.com/authorize';
const TOKEN_URL = 'https://openapi.zhihu.com/access_token';
const OPEN_API_BASE = 'https://developer.zhihu.com/api/v1';

export class OAuthNotConfiguredError extends Error {
  constructor() {
    super('知乎 OAuth 尚未配置完整（ZHIHU_OAUTH_APP_ID / APP_KEY / REDIRECT_URI），暂不能发起授权');
    this.name = 'OAuthNotConfiguredError';
    this.code = 'OAUTH_NOT_CONFIGURED';
  }
}

// 三项环境变量齐备才返回 true；缺任一返回 false（路由层据此返回 not_configured，不报错）。
// redirect_uri 必须与赛事页面/开放平台登记值完全一致后才算配置完成——构造授权 URL 与
// 换取 Token 必须使用同一个登记地址（official hackathon-oauth.md「回调与授权」）。
export function isOAuthConfigured() {
  return Boolean(APP_ID && APP_KEY && REDIRECT_URI);
}

function assertConfigured() {
  if (!isOAuthConfigured()) throw new OAuthNotConfiguredError();
}

/* ---------------- 授权会话 cookie（回调身份找回的第二通道）----------------
   官方已知缺口：授权回调可能不回传 state（知乎 2077 线上实测，references/oauth.md 协议待确认项 #1），
   而 zhidao-demo 的浏览器端凭证是 localStorage Bearer、不会随知乎重定向回到回调 URL。
   因此发起授权时种一枚 10 分钟 HttpOnly 短时 cookie（值 = 主体.ts.HMAC(app_key)），回调由此找回发起者；
   app_key 作为 HMAC 密钥不落任何前端可见位置。
   主体两种形态：绑定流（已登录用户在「我的」页授权）= userId；登录流（登录页知乎登录）= "L:" + 随机 nonce。
   这是黑客松联调基线的身份方案：文档明确该形态不能宣称通过标准登录 CSRF 校验。 */
const OAUTH_COOKIE_NAME = 'zhidao_oauth_session';
const OAUTH_COOKIE_TTL_MS = 10 * 60 * 1000;

export function oauthCookieHeader(subject) {
  const ts = Date.now();
  const mac = crypto.createHmac('sha256', APP_KEY).update(`${subject}.${ts}`).digest('base64url');
  const value = encodeURIComponent(`${subject}.${ts}.${mac}`);
  return `${OAUTH_COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.round(OAUTH_COOKIE_TTL_MS / 1000)}`;
}

// 登录流的 cookie 主体：随机 nonce（回调时只用于确认「这是同一浏览器发起的授权」，真正身份来自 /user 接口）
export function newLoginNonceSubject() {
  return `L:${crypto.randomBytes(12).toString('base64url')}`;
}

// 返回签名有效的 cookie 主体（userId 或 "L:<nonce>"），无效/过期/被篡改返回空串
export function readOAuthCookieSubject(req) {
  const raw = (req.headers.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${OAUTH_COOKIE_NAME}=`));
  if (!raw) return '';
  const value = decodeURIComponent(raw.slice(OAUTH_COOKIE_NAME.length + 1));
  const parts = value.split('.');
  if (parts.length !== 3) return '';
  const [subject, ts, mac] = parts;
  if (!subject || Date.now() - Number(ts) > OAUTH_COOKIE_TTL_MS) return '';
  const expect = crypto.createHmac('sha256', APP_KEY).update(`${subject}.${ts}`).digest('base64url');
  if (mac.length === expect.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) {
    return subject;
  }
  return '';
}

// 生成授权跳转 URL。state 由调用方生成并暂存：官方实测回调可能不回传 state，
// 因此校验必须是「有则强校验、无则放行并如实标记」（见 routes.js 回调），不能宣称生产级 CSRF 防护。
export function buildAuthorizeUrl(state) {
  assertConfigured();
  const qs = new URLSearchParams({
    redirect_uri: REDIRECT_URI,
    app_id: APP_ID,
    response_type: 'code',
    state: String(state || '')
  });
  return `${AUTHORIZE_URL}?${qs.toString()}`;
}

// 回调地址的 origin（公开配置，前端据此提示「授权后将进入哪个域名」）
export function oauthRedirectOrigin() {
  if (!REDIRECT_URI) return '';
  try {
    return new URL(REDIRECT_URI).origin;
  } catch {
    return '';
  }
}

// 授权用户基础信息（官方 hackathon-user-profile-api.md）：
// 仅 Bearer <OAuth access_token>，不带 Access Secret / X-OAuth-Token / 时间戳。
// 无正式 schema：字段缺失必须兼容；uid 是可能超出 JS 安全整数的 int64，须无损解析为字符串。
// 鉴权失败/无有效标识时必须报错停止，不能用空对象建立登录会话（官方「响应处理」要求）。
export async function fetchOAuthUserProfile(token) {
  if (!token) throw new AIError('缺少知乎 OAuth access token');
  const res = await fetch('https://openapi.zhihu.com/user', {
    headers: { Authorization: `Bearer ${String(token)}` }
  });
  if (!res.ok) throw new AIError(`获取授权用户信息失败（HTTP ${res.status}）`);
  const text = await res.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AIError('授权用户信息返回了无法解析的内容');
  }
  // uid 无损解析：先按字符串从原文提取（JSON.parse 会把大 int64 降精度）
  const uidRaw = text.match(/"uid"\s*:\s*(\d+)/);
  const uid = uidRaw ? uidRaw[1] : '';
  const src = payload && typeof payload === 'object' ? payload : {};
  const identity = String(src.hash_id || uid || '').trim();
  if (!identity) {
    throw new AIError('授权用户信息缺少有效标识（hash_id/uid），无法建立登录会话');
  }
  return {
    identity, // 稳定身份键：hash_id 优先，退回无损 uid 字符串
    uid,
    name: String(src.fullname || src.name || '').trim().slice(0, 20),
    avatarUrl: String(src.avatar_path || src.avatar_url || '').trim(),
    headline: String(src.headline || '').trim().slice(0, 60),
    url: String(src.url || '').trim()
  };
}

// 用回调授权码换访问令牌。表单字段与响应结构均来自官方 references/oauth.md；
// app_key 只进请求体，绝不进 URL、日志或前端响应。
export async function exchangeCodeForToken(code) {
  assertConfigured();
  if (!code) throw new AIError('回调缺少授权码（authorization_code）');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      app_id: APP_ID,
      app_key: APP_KEY,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
      code: String(code)
    })
  });
  if (!res.ok) {
    // 只打状态码不打响应体，避免把服务端回显的敏感内容写进日志
    throw new AIError(`知乎 OAuth token 交换失败（HTTP ${res.status}）`);
  }
  const payload = await res.json().catch(() => null);
  // 官方说明：响应业务字段 code:20000 表示成功；应优先检查 access_token 是否存在，不把 20000 当错误。
  // 兼容可能的 {data:{...}} 包裹形态。
  const src = payload?.access_token ? payload : payload?.data || payload?.Data || null;
  const token = src?.access_token;
  if (!token) {
    const message = typeof payload?.message === 'string' ? payload.message.slice(0, 120) : '';
    throw new AIError(`知乎 OAuth token 交换返回缺少 access_token${message ? `：${message}` : ''}`);
  }
  const expiresIn = Number(src?.expires_in);
  return {
    accessToken: String(token),
    expiresIn: Number.isFinite(expiresIn) ? expiresIn : 0,
    // 协议未定义 open_id；用户身份以 access_token 为准（users.zhihu_open_id 字段留作官方补充该能力后使用）
    openId: ''
  };
}

// 用 access token 拉取授权用户的原始数据（近期收藏 / 收藏夹 / 关注），供 fingerprint.js 归纳成知识指纹。
// 列表接口双凭证：Access Secret 鉴权调用方 + X-OAuth-Token 指明被代表的用户（两套凭证，缺一不可）。
// 原始数据只进提示词做归纳，不落库原文（最小化数据留存）。
// 官方 schema：Data.Items；近期收藏无分页、只适合读最近一批；收藏夹内容依赖首个收藏夹 UrlToken（无收藏夹 = 空数据，不算失败）。
export async function fetchUserFingerprintRaw(token) {
  assertConfigured();
  if (!token) throw new AIError('缺少知乎 OAuth access token');
  // 单项失败不拖垮整体：指纹归纳接受部分数据（如实交给提示词，不伪造缺失部分）
  const [collections, favlists, followees, contents] = await Promise.allSettled([
    zhihuGet(`${OPEN_API_BASE}/user/collections`, { Limit: '20' }, 15000, token),
    zhihuGet(`${OPEN_API_BASE}/user/favlists`, { Limit: '10' }, 15000, token),
    zhihuGet(`${OPEN_API_BASE}/user/followees`, { Offset: '0', Limit: '20' }, 15000, token),
    zhihuGet(`${OPEN_API_BASE}/user/contents`, { ContentType: 'all', Offset: '0', Limit: '10', SortField: 'ts', SortOrder: 'desc' }, 15000, token)
  ]);
  const itemsOf = (r) => (r.status === 'fulfilled' && Array.isArray(r.value?.Items) ? r.value.Items : []);
  // 首个收藏夹的内容做一次温和增强（失败或无收藏夹都留空）
  let favlistItems = [];
  if (favlists.status === 'fulfilled') {
    const first = Array.isArray(favlists.value?.Items) ? favlists.value.Items[0] : null;
    const urlToken = first?.UrlToken;
    if (urlToken != null) {
      try {
        const detail = await zhihuGet(
          `${OPEN_API_BASE}/user/favlist_contents`,
          { FavlistUrlToken: String(urlToken), Offset: '0', Limit: '10' },
          15000,
          token
        );
        favlistItems = Array.isArray(detail?.Items) ? detail.Items : [];
      } catch {
        favlistItems = [];
      }
    }
  }
  return {
    favorites: itemsOf(collections).concat(favlistItems).slice(0, 30),
    favlists: (favlists.status === 'fulfilled' && Array.isArray(favlists.value?.Items) ? favlists.value.Items : []).slice(0, 10),
    followees: itemsOf(followees).slice(0, 20),
    contents: itemsOf(contents).slice(0, 10),
    raw: null
  };
}
