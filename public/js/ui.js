// 通用 UI 工具：主题、看山 IP、DOM 构建、toast、加载遮罩、Markdown（DOMPurify 净化）、掌握度配色

/* ---------------- 应用名与看山 IP ---------------- */
export const APP_NAME = '看山知山';

// 语义动作 → 素材文件（刘看山 © 知乎，官方渠道素材，Demo 非商用）
const KANSHAN_FILES = {
  greet: 'hello.gif',     // 打招呼：欢迎/开场
  idle: 'idle.gif',       // 待机：陪伴/中性
  walk: 'walk.gif',       // 晃悠：通用等待
  typing: 'typing.gif',   // 用电脑：AI 处理中
  sleep: 'sleep.gif',     // 瞌睡：空态
  ball: 'ball.gif'        // 运球：庆祝
};

export function kanshan(action = 'idle', size = 96, cls = '', alt = '刘看山') {
  const file = KANSHAN_FILES[action] || KANSHAN_FILES.idle;
  return `<img class="kanshan ${cls}" src="/img/kanshan/${file}" width="${size}" height="${size}" loading="lazy" alt="${esc(alt)}" />`;
}

// 庆祝弹层：看山运球，3.2 秒自动消失；独立容器（不受 overlay 清空影响）、防叠加、点击可关闭
export function celebrate(text = '看山为你运球庆祝！') {
  const wrap = document.getElementById('celebrate-wrap');
  if (!wrap) return;
  // 防叠加：先移除尚未消失的旧弹层
  wrap.querySelectorAll('.celebrate-box').forEach((b) => b.remove());
  const box = el(`<div class="celebrate-box" title="点击关闭">${kanshan('ball', 132)}<div class="celebrate-txt">${esc(text)}</div></div>`);
  const close = () => {
    if (!box.isConnected) return;
    box.classList.add('leave');
    setTimeout(() => box.remove(), 450);
  };
  box.addEventListener('click', close);
  wrap.appendChild(box);
  setTimeout(() => box.classList.add('leave'), 2500);
  setTimeout(close, 3000);
}

/* ---------------- 深色模式 ---------------- */
const THEME_KEY = 'zhidao_theme';

export function initTheme() {
  let t = localStorage.getItem(THEME_KEY);
  if (!t) {
    t = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  applyTheme(t);
}

export function getTheme() {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

export function toggleTheme() {
  applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

function applyTheme(t) {
  localStorage.setItem(THEME_KEY, t);
  document.documentElement.classList.toggle('dark', t === 'dark');
  document.documentElement.style.colorScheme = t;
}

// 图表配色（随主题切换）
export function chartPalette() {
  const dark = getTheme() === 'dark';
  return {
    dark,
    ink: dark ? '#e8ecf1' : '#1f2329',
    ink2: dark ? '#a8b1bd' : '#5f6672',
    ink3: dark ? '#6f7884' : '#9aa0aa',
    line: dark ? '#2a323d' : '#e6e9ee',
    grid: dark ? '#2a323d' : '#eef1f5',
    card: dark ? '#1a2028' : '#ffffff',
    tooltipBg: dark ? '#232b35' : '#ffffff',
    primary: dark ? '#3d8bff' : '#0066ff',
    spine: dark ? '#8b96a5' : '#5b6675',
    rib: dark ? '#57626f' : '#9aa6b6',
    twig: dark ? '#454f5c' : '#c3ccd8',
    series: dark
      ? ['#4d9fff', '#2ecc9a', '#ffb14d', '#ff7b8a', '#b58bff', '#3fd8d8']
      : ['#0066ff', '#00b578', '#ff9f1c', '#fa5151', '#8b5cf6', '#06b6d4']
  };
}

/* ---------------- DOM 工具 ---------------- */

export function el(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild;
}

export function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function toast(msg, type = '') {
  const wrap = document.getElementById('toast-wrap');
  const t = el(`<div class="toast ${type}">${esc(msg)}</div>`);
  wrap.appendChild(t);
  setTimeout(() => t.remove(), type === 'err' ? 6000 : 3500);
}

export function showOverlay(text, sub = '', mascotAction = 'typing') {
  hideOverlay();
  const wrap = document.getElementById('overlay-wrap');
  const file = KANSHAN_FILES[mascotAction] || KANSHAN_FILES.typing;
  wrap.innerHTML = `
    <div class="overlay">
      <div class="overlay-mascot">
        <img src="/img/kanshan/${file}" width="108" height="108" alt="刘看山"
          onerror="this.style.display='none';this.nextElementSibling.style.display='block';" />
        <div class="spinner-fallback"></div>
      </div>
      <div class="txt">${esc(text)}</div>
      ${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
    </div>`;
}

export function hideOverlay() {
  document.getElementById('overlay-wrap').innerHTML = '';
}

// Markdown 渲染：marked + DOMPurify 双重净化（服务端已消毒，此处兜底）
export function md(text) {
  let html = '';
  try {
    html = window.marked.parse(String(text || ''), { breaks: true });
  } catch {
    html = `<p>${esc(text)}</p>`;
  }
  try {
    html = window.DOMPurify.sanitize(html, {
      ALLOWED_TAGS: [
        'h1','h2','h3','h4','h5','h6','p','br','hr','ul','ol','li','blockquote',
        'pre','code','em','strong','del','s','a','img','table','thead','tbody','tr','th','td',
        'span','div','input','sup','sub','kbd','mark'
      ],
      ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'class', 'align', 'type', 'disabled', 'checked'],
      FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick']
    });
  } catch {
    /* DOMPurify 缺失时已由服务端消毒兜底 */
  }
  return html;
}

// 掌握度 0-100 → 档位配色
export function masteryLevel(v) {
  if (v >= 85) return 3;
  if (v >= 60) return 2;
  if (v >= 30) return 1;
  return 0;
}

export function masteryColor(v) {
  const dark = getTheme() === 'dark';
  return dark
    ? ['#ff7b7b', '#ffb14d', '#4cd98a', '#2ecc9a'][masteryLevel(v)]
    : ['#fa5151', '#ff9f1c', '#2fb26a', '#00b578'][masteryLevel(v)];
}

export function masteryBar(topic) {
  const lv = masteryLevel(topic.mastery);
  return `
    <span class="mastery-pct mc-${lv}">${topic.mastery}%</span>
    <span class="mastery-bar"><i class="mb-${lv}" style="width:${Math.max(3, topic.mastery)}%"></i></span>`;
}

export function stageStatusChip(status) {
  const map = {
    pending: ['chip-gray', '未开始'],
    learning: ['chip-blue', '学习中'],
    tested: ['chip-amber', '已测验'],
    reviewed: ['chip-green', '已复盘']
  };
  const [cls, label] = map[status] || ['chip-gray', status];
  return `<span class="chip ${cls}">${label}</span>`;
}

export function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
}

export function dayKey(d) {
  const dt = new Date(d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function avgMastery(stage) {
  if (!stage.topics.length) return 0;
  return Math.round(stage.topics.reduce((s, t) => s + t.mastery, 0) / stage.topics.length);
}

export function totalHours(plan) {
  return plan.stages.reduce((s, st) => s + st.topics.reduce((x, t) => x + t.hours, 0), 0);
}

// 简易 HTML 转义后的多行文本
export function multiline(s) {
  return esc(s).replaceAll('\n', '<br>');
}

export function debounce(fn, ms = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// 触屏环境判断（以手指为主要输入方式）：用于跳过进页自动弹键盘、Enter 改换行、提示文案触屏化等
export function isCoarse() {
  return window.matchMedia ? window.matchMedia('(pointer: coarse)').matches : false;
}

/* ---------------- 知乎开放平台资源渲染（搜索集成共用） ---------------- */

const ZHIHU_STATUS_TEXT = {
  unconfigured: '知乎资源功能未配置（缺少开放平台密钥），本功能暂时不可用',
  empty: '暂未找到与本阶段强相关的讨论，可稍后再试或换个关键词学习',
  unavailable: '知乎资源检索暂不可用，请稍后重试（不影响本阶段学习）'
};

// 完整资源块：状态兜底 + 资源卡片列表（来源/认证/权威等级/赞评数标注，全部转义）
export function zhihuResourcesHtml(out) {
  if (!out || !Array.isArray(out.items) || out.items.length === 0) {
    return `<div class="zhihu-status">${esc(out?.message || ZHIHU_STATUS_TEXT[out?.status] || ZHIHU_STATUS_TEXT.empty)}</div>`;
  }
  const cards = out.items
    .map(
      (it) => `
    <a class="zhihu-item" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">
      <div class="zhihu-item-head">
        <span class="zhihu-src ${it.source === 'global' ? 'global' : 'zhihu'}">${it.source === 'global' ? '全网' : '知乎'}</span>
        <b>${esc(it.title)}</b>
      </div>
      <div class="zhihu-meta">
        <span class="zhihu-author">${esc(it.author)}</span>
        ${it.badgeText ? `<span class="zhihu-badge">✔ ${esc(it.badgeText)}</span>` : ''}
        ${it.authorityLabel ? `<span class="zhihu-authority">${esc(it.authorityLabel)}</span>` : ''}
        <span>👍 ${it.votes}</span>
        <span>💬 ${it.comments}</span>
        ${it.contentType ? `<span>${esc(it.contentType)}</span>` : ''}
      </div>
      ${it.summary ? `<div class="zhihu-summary">${esc(it.summary)}…</div>` : ''}
    </a>`
    )
    .join('');
  return `${out.status === 'degraded' ? '<div class="zhihu-status">⚠️ 知乎接口暂时受限，以下为缓存的历史资源</div>' : ''}${cards}`;
}

// 阶段详情里的轻量资源条：仅标题 chip，点击直达原文
export function zhihuChipsHtml(out) {
  if (!out || !Array.isArray(out.items) || out.items.length === 0) return '';
  const chips = out.items
    .slice(0, 4)
    .map(
      (it) =>
        `<a class="zhihu-res-chip" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" title="${esc(it.title)}">🔗 ${esc(it.title.slice(0, 18))}</a>`
    )
    .join('');
  return `<div class="stage-res">🔍 知乎相关：${chips}</div>`;
}

// 阶段 resources 渲染：兼容两种形态——
// 旧纯字符串（模型输出的资源类型名，如「官方文档」）与新结构化对象（规划后由知乎检索回填：
// {type:'zhihu', title, url, author, votes, summary, authorityLabel}），对象渲染为可点击链接
export function stageResourcesHtml(resources) {
  const list = Array.isArray(resources) ? resources : [];
  if (!list.length) return '';
  const parts = list
    .map((r) => {
      if (typeof r === 'string') return esc(r);
      if (r && r.url) {
        const votes = r.votes ? ` · 👍${r.votes}` : '';
        const author = r.author ? ` · ${esc(r.author)}` : '';
        return `<a class="zhihu-res-chip" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer" title="${esc(r.title || '')}">🔍 知乎 ${esc(String(r.title || '').slice(0, 18))}${author}${votes}</a>`;
      }
      const t = r && r.title ? String(r.title) : '';
      return t ? esc(t) : '';
    })
    .filter(Boolean);
  return parts.length ? `<div class="stage-res">📚 资源建议：${parts.join(' / ')}</div>` : '';
}
