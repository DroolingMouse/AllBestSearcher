// 知乎开放平台额度悬浮窗：右下角可收缩悬浮球/面板，展开状态记忆（localStorage）
// 展示项目在用的全部开放平台额度组（搜索两族/问题发现/热榜/知乎直答）；
// 查询本身不消耗业务额度；60s 模块级缓存，跨路由切换不重复请求；未登录时整体隐藏；
// 游客登录态时面板顶部额外展示「AI 体验额度」（/auth/guest-budget，只读计数桶）
import { api, getToken } from './api.js';
import { esc } from './ui.js';

const OPEN_KEY = 'zhidao_qfw_open';
let cache = { at: 0, data: null };
let guestCache = { at: 0, data: null };
let visible = false;
let root = null;

// apiId → 中文名兜底：额度接口 APIName 缺失时不裸显英文 ID
const API_ID_NAMES = {
  zhihu_search: '知乎站内搜索',
  global_search: '全网搜索',
  question_discovery: '问题发现（真题/回答摘要）',
  hot_list: '热榜灵感',
  zhida_openai: '知乎直答（第二裁判）'
};

function isOpen() {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function setOpen(v) {
  try {
    localStorage.setItem(OPEN_KEY, v ? '1' : '0');
  } catch {
    /* 忽略 */
  }
}

function ensureDom() {
  if (root) return;
  root = document.createElement('div');
  root.className = 'qfw';
  root.innerHTML = `
    <button class="qfw-fab" id="qfw-fab" aria-label="知乎开放平台额度" aria-expanded="false" aria-controls="qfw-panel">
      <span class="qfw-dot" id="qfw-dot"></span>🌐<span class="qfw-fab-txt">额度</span>
    </button>
    <div class="qfw-panel" id="qfw-panel" role="region" aria-label="知乎开放平台额度">
      <div class="qp-head">
        <span class="qp-title">🌐 开放平台额度</span>
        <span class="qp-actions">
          <button class="qp-refresh" id="qfw-refresh" title="刷新额度">⟳</button>
          <button class="qp-min" id="qfw-min" title="收起">—</button>
        </span>
      </div>
      <div class="qp-body" id="qfw-body"><div class="qp-note">额度查询中…</div></div>
      <div class="qp-foot">额度详情见「我的」页 · 点外部区域收起</div>
    </div>`;
  document.getElementById('app-return').appendChild(root);

  const fab = root.querySelector('#qfw-fab');
  const minimize = root.querySelector('#qfw-min');
  fab.addEventListener('click', () => {
    toggle(!isOpen());
    if (isOpen()) minimize.focus();
  });
  root.querySelector('#qfw-min').addEventListener('click', (e) => {
    e.stopPropagation();
    toggle(false);
    fab.focus();
  });
  root.querySelector('#qfw-refresh').addEventListener('click', (e) => {
    e.stopPropagation();
    load(true);
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      toggle(false);
      fab.focus();
    }
  });
  // 展开状态下点击面板外任意区域收起（悬浮球自身的点击不算“外部”）
  document.addEventListener('click', (e) => {
    if (!visible || !isOpen()) return;
    const panel = root.querySelector('.qfw-panel');
    const fab = root.querySelector('.qfw-fab');
    if (panel.contains(e.target) || fab.contains(e.target)) return;
    setOpen(false);
    applyState();
  });
}

function applyState() {
  const open = visible && isOpen();
  root.classList.toggle('is-open', open);
  root.querySelector('#qfw-fab').setAttribute('aria-expanded', String(open));
  if (open) load(false);
}

function toggle(open) {
  setOpen(open);
  applyState();
}

async function load(force) {
  if (!getToken()) return;
  const body = root?.querySelector('#qfw-body');
  if (!body) return;
  if (!force && cache.data && Date.now() - cache.at < 60000) {
    renderBody(cache.data, await loadGuestBudget(false));
    return;
  }
  body.innerHTML = '<div class="qp-note">额度查询中…</div>';
  try {
    const out = await api.zhihuQuota();
    cache = { at: Date.now(), data: out };
    renderBody(out, await loadGuestBudget(force));
  } catch {
    body.innerHTML = '<div class="qp-note">额度查询失败，点 ⟳ 重试</div>';
  }
}

// 游客 AI 体验额度（30s 缓存）；正式账号返回 {guest:false}，不展示
async function loadGuestBudget(force) {
  try {
    if (!force && guestCache.data && Date.now() - guestCache.at < 30000) return guestCache.data;
    const data = await api.guestBudget();
    guestCache = { at: Date.now(), data };
    return data;
  } catch {
    return null;
  }
}

function renderBody(out, guestBudget) {
  const body = root?.querySelector('#qfw-body');
  if (!body) return;
  // 游客体验额度小节（放最上：这是游客最该先看到的限制）
  const guestHtml =
    guestBudget && guestBudget.guest
      ? `<div class="qp-item qp-guest">
           <div class="qp-name"><span>🚀 AI 体验额度（今日）</span><span>${guestBudget.dailyRemaining}/${guestBudget.dailyLimit}</span></div>
           <div class="qp-bar"><i style="width:${guestBudget.dailyLimit > 0 ? Math.max(0, Math.min(100, (guestBudget.dailyRemaining / guestBudget.dailyLimit) * 100)) : 0}%;background:${guestBudget.dailyRemaining > 0 ? 'var(--primary)' : 'var(--red)'};"></i></div>
         </div>`
      : '';
  if (!out?.configured) {
    body.innerHTML = `${guestHtml}<div class="qp-note">⚠️ 未接入知乎开放平台</div>`;
    setDot(0);
    return;
  }
  if (!Array.isArray(out.items) || !out.items.length) {
    body.innerHTML = `${guestHtml}<div class="qp-note">额度信息暂不可用，点 ⟳ 重试</div>`;
    return;
  }
  let worst = 100;
  const rows = out.items
    .map((q) => {
      const total = Number(q.total) || 0;
      const remaining = Number(q.remaining) || 0;
      const hasNum = q.total != null && q.remaining != null;
      const ratio = hasNum && total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : null;
      if (ratio != null) worst = Math.min(worst, ratio);
      const name = q.apiName || API_ID_NAMES[q.apiId] || q.apiId || '额度';
      if (!hasNum) {
        // 无额度口径的能力（如接口未返回直答组）：如实标注，不硬编数字、不影响圆点颜色
        return `<div class="qp-item"><div class="qp-name"><span>${esc(name)}</span><span>按需触发</span></div></div>`;
      }
      const color = ratio > 30 ? 'var(--green)' : ratio > 10 ? 'var(--amber)' : 'var(--red)';
      return `
        <div class="qp-item">
          <div class="qp-name"><span>${esc(name)}</span><span>${remaining}/${total}</span></div>
          <div class="qp-bar"><i style="width:${ratio}%;background:${color};"></i></div>
        </div>`;
    })
    .join('');
  // 直答若接口未返回，补一行如实标注（仅边缘判分触发，消耗极低）
  const zhidaLine = out.items.some((q) => q.apiId === 'zhida_openai')
    ? ''
    : `<div class="qp-note" style="margin-top:6px;">💡 知乎直答（第二裁判）仅边缘判分时触发，未返回额度口径</div>`;
  body.innerHTML = `${guestHtml}${rows}${zhidaLine}<div class="qp-note" style="margin-top:6px;">OAuth 登录 / 知识指纹：独立口径，不占开放平台额度</div>`;
  setDot(worst);
}

// 悬浮球上的小圆点随最低余量变色：绿(>30%) / 橙(10~30%) / 红(<10%)
function setDot(ratio) {
  const dot = root?.querySelector('#qfw-dot');
  if (!dot) return;
  dot.style.background = ratio > 30 ? 'var(--green)' : ratio > 10 ? 'var(--amber)' : 'var(--red)';
}

// 登录态变化时由 app.js 调用：未登录整体隐藏
export function setQuotaWidgetVisible(v) {
  visible = Boolean(v);
  ensureDom();
  root.classList.toggle('is-hidden', !visible);
  if (visible) applyState();
}
