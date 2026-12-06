// 移动端一级页宫格（美团式图标卡）：「学习闭环」与「资产」两个一级 Tab 的页面主体。
// 图标项与桌面侧边栏分组一一对应（语义同源：app.js renderSidebar），禁用条件复用同一套规则；
// 底部 Tab 承接移动和平板导航，桌面使用侧边栏。
import { el, esc } from '../ui.js';

export function renderHub(kind, ctx) {
  const main = document.getElementById('main');
  const { session, stage, stageReady } = ctx;
  const hasPlan = Boolean(session?.plan);
  const hash = location.hash || '';
  // 复盘入口与侧边栏同规则：阶段测验过（tested）或已复盘（reviewed）才可用
  const reviewable = Boolean(stage && ['tested', 'reviewed'].includes(stage.status));

  const item = (href, icon, label, { disabled = false, active = false, title = '' } = {}) => `
    <a class="hub-item ${active ? 'active' : ''} ${disabled ? 'is-disabled' : ''}"
       href="${disabled ? 'javascript:void(0)' : href}"
       ${disabled ? 'aria-disabled="true" tabindex="-1"' : ''}
       ${active && !disabled ? 'aria-current="page"' : ''}>
      <span class="h-ico" aria-hidden="true">${icon}</span><span class="h-tx">${label}</span>
      ${disabled ? `<span class="hub-reason">${esc(title || '先生成路径')}</span>` : ''}
    </a>`;

  let sections = '';
  if (kind === 'loop') {
    sections = `
      <div class="card">
        <h2>${stage ? `当前阶段 · ${esc(stage.name)}` : '阶段任务'}</h2>
        <div class="hub-grid">
          ${item('#/stages', '📋', '阶段详情', { disabled: !hasPlan, active: hash.startsWith('#/stages') })}
          ${item(stage ? `#/learn/${stage.id}` : '#/loop', '📖', '笔记及学习', { disabled: !stageReady, active: hash.startsWith('#/learn') })}
          ${item(stage ? `#/quiz/${stage.id}` : '#/loop', '✏️', '测验', { disabled: !stageReady, active: hash.startsWith('#/quiz') })}
          ${item(stage ? `#/review/${stage.id}` : '#/loop', '🔁', '阶段复盘', { disabled: !reviewable, active: hash.startsWith('#/review'), title: '完成测验后可用' })}
        </div>
      </div>
      <div class="card" style="margin-top:16px;">
        <h2>计划与记录</h2>
        <div class="hub-grid">
          ${item('#/plan', '🦴', '路径总览', { disabled: !hasPlan, active: hash.startsWith('#/plan') && !hash.startsWith('#/plan/edit') })}
          ${item('#/plan/edit', '✎', '编辑计划', { disabled: !hasPlan, active: hash.startsWith('#/plan/edit') })}
          ${item('#/dashboard', '📊', '数据看板', { disabled: !hasPlan, active: hash.startsWith('#/dashboard') })}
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
    ? { icon: '🔁', title: '学习闭环', sub: '从当前阶段进入笔记、测验或复盘。' }
    : { icon: '🎒', title: '资产', sub: '查看学习地图和相册，回顾已经走过的阶段。' };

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
