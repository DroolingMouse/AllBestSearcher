// 移动端一级页宫格（美团式图标卡）：「学习闭环」与「资产」两个一级 Tab 的页面主体。
// 图标项与桌面侧边栏分组一一对应（语义同源：app.js renderSidebar），禁用条件复用同一套规则；
// 桌面端不渲染本页——侧边栏没有 #/loop、#/assets/hub 入口，底部 Tab 仅窄屏显示（CSS 760px 断点）。
import { el, esc } from '../ui.js';

export function renderHub(kind, ctx) {
  const main = document.getElementById('main');
  const { session, stage, stageReady, navigate } = ctx;
  const hasPlan = Boolean(session?.plan);
  const hash = location.hash || '';
  // 复盘入口与侧边栏同规则：阶段测验过（tested）或已复盘（reviewed）才可用
  const reviewable = Boolean(stage && ['tested', 'reviewed'].includes(stage.status));

  const item = (href, icon, label, { disabled = false, active = false, title = '' } = {}) => `
    <a class="hub-item ${active ? 'active' : ''} ${disabled ? 'is-disabled' : ''}"
       href="${disabled ? 'javascript:void(0)' : href}"
       ${disabled ? `title="${esc(title || '先生成学习路径后可用')}"` : ''}>
      <span class="h-ico">${icon}</span><span class="h-tx">${label}</span>
    </a>`;

  let sections = '';
  if (kind === 'loop') {
    sections = `
      <div class="card">
        <h3>🔁 学习闭环</h3>
        <div class="hub-grid">
          ${item('#/dashboard', '📊', '数据看板', { disabled: !hasPlan, active: hash.startsWith('#/dashboard') })}
          ${item('#/stages', '📋', '阶段详情', { disabled: !hasPlan, active: hash.startsWith('#/stages') })}
          ${item('#/plan', '🦴', '路径总览', { disabled: !hasPlan, active: hash.startsWith('#/plan') && !hash.startsWith('#/plan/edit') })}
          ${item('#/plan/edit', '✎', '编辑计划', { disabled: !hasPlan, active: hash.startsWith('#/plan/edit') })}
          ${item(stage ? `#/learn/${stage.id}` : '#/loop', '📖', '笔记及学习', { disabled: !stageReady, active: hash.startsWith('#/learn') })}
          ${item(stage ? `#/quiz/${stage.id}` : '#/loop', '✏️', '测验', { disabled: !stageReady, active: hash.startsWith('#/quiz') })}
        </div>
      </div>
      <div class="card" style="margin-top:16px;">
        <h3>🧷 复盘与调整</h3>
        <div class="hub-grid">
          ${item(stage ? `#/review/${stage.id}` : '#/loop', '🔁', '阶段复盘', { disabled: !reviewable, active: hash.startsWith('#/review'), title: '完成本阶段测验后可复盘' })}
          ${item('#/experiences', '🗄️', '经验库', { active: hash.startsWith('#/experiences') })}
        </div>
      </div>`;
  } else {
    sections = `
      <div class="card">
        <h3>🎒 资产（激励系统）</h3>
        <div class="hub-grid">
          ${item('#/assets/map', '🗺️', '学习地图', { disabled: !hasPlan, active: hash.startsWith('#/assets/map') })}
          ${item('#/assets/album', '📷', '相册', { active: hash.startsWith('#/assets/album') })}
        </div>
        <p style="color:var(--ink-3);font-size:12px;margin:10px 0 0;">🎓 毕业攻略：完成全部阶段复盘后，在学习地图页点「毕业攻略」即可生成专属旅行攻略</p>
      </div>`;
  }

  const head = kind === 'loop'
    ? { icon: '🔁', title: '学习闭环', sub: '从路径、学习、测验到复盘的完整闭环——点图标直达对应页面' }
    : { icon: '🎒', title: '资产', sub: '你的激励系统：学习地图、旅程相册与毕业攻略' };

  main.innerHTML = '';
  const page = el(`
    <div class="hub-page">
      <div class="page-head">
        <h1>${head.icon} ${head.title}</h1>
        <p class="page-sub">${head.sub}</p>
      </div>
      ${sections}
    </div>`);
  main.appendChild(page);
}
