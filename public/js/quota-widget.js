// 知乎开放平台额度悬浮窗：右下角可收缩悬浮球/面板，展开状态记忆（localStorage）
// 查询本身不消耗业务额度；60s 模块级缓存，跨路由切换不重复请求；未登录时整体隐藏
import { api, getToken } from './api.js';
import { esc } from './ui.js';

const OPEN_KEY = 'zhidao_qfw_open';
let cache = { at: 0, data: null };
let visible = false;
let root = null;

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
    <button class="qfw-fab" id="qfw-fab" title="知乎开放平台搜索额度">
      <span class="qfw-dot" id="qfw-dot"></span>🌐<span class="qfw-fab-txt">额度</span>
    </button>
    <div class="qfw-panel" id="qfw-panel">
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
  document.body.appendChild(root);

  root.querySelector('#qfw-fab').addEventListener('click', () => toggle(true));
  root.querySelector('#qfw-min').addEventListener('click', (e) => {
    e.stopPropagation();
    toggle(false);
  });
  root.querySelector('#qfw-refresh').addEventListener('click', (e) => {
    e.stopPropagation();
    load(true);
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
    renderBody(cache.data);
    return;
  }
  body.innerHTML = '<div class="qp-note">额度查询中…</div>';
  try {
    const out = await api.zhihuQuota();
    cache = { at: Date.now(), data: out };
    renderBody(out);
  } catch {
    body.innerHTML = '<div class="qp-note">额度查询失败，点 ⟳ 重试</div>';
  }
}

function renderBody(out) {
  const body = root?.querySelector('#qfw-body');
  if (!body) return;
  if (!out?.configured) {
    body.innerHTML = '<div class="qp-note">⚠️ 未接入知乎开放平台</div>';
    setDot(0);
    return;
  }
  if (!Array.isArray(out.items) || !out.items.length) {
    body.innerHTML = '<div class="qp-note">额度信息暂不可用，点 ⟳ 重试</div>';
    return;
  }
  let worst = 100;
  body.innerHTML = out.items
    .map((q) => {
      const total = Number(q.total) || 0;
      const remaining = Number(q.remaining) || 0;
      const ratio = total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;
      worst = Math.min(worst, ratio);
      const color = ratio > 30 ? 'var(--green)' : ratio > 10 ? 'var(--amber)' : 'var(--red)';
      return `
        <div class="qp-item">
          <div class="qp-name"><span>${esc(q.apiName || q.apiId || '搜索额度')}</span><span>${remaining}/${total}</span></div>
          <div class="qp-bar"><i style="width:${ratio}%;background:${color};"></i></div>
        </div>`;
    })
    .join('');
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
