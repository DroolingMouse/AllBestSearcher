// 入口：侧边栏（闭环导航）+ 移动端底部 Tab + hash 路由 + 登录守卫 + 主题
import { api, authApi, getToken, setToken, getActivePlanId, setActivePlanId } from './api.js';
import { esc, toast, initTheme, toggleTheme, getTheme, kanshan, APP_NAME } from './ui.js';
import { setQuotaWidgetVisible } from './quota-widget.js';
import { syncGuestBanner } from './guest-banner.js';
import { renderAuth } from './views/auth.js';
import { renderHome } from './views/home.js';
import { renderHub } from './views/hub.js';
import { renderDiagnosis } from './views/diagnosis.js';
import { renderPlan } from './views/plan.js';
import { renderPlanEdit } from './views/plan-edit.js';
import { renderLearn } from './views/learn.js';
import { renderQuiz } from './views/quiz.js';
import { renderReview, renderExperiences } from './views/review.js';
import { renderDashboard } from './views/dashboard.js';
import { renderStages } from './views/stages.js';
import { renderMapPage } from './views/map.js';
import { renderAlbum } from './views/album.js';
import { renderMe } from './views/me.js';
import { renderPlanNew } from './views/plan-new.js';
import { renderClarifyPage } from './views/clarify.js';
import { initTutor, setTutorContext } from './tutor.js';
import { maybeShowOnboarding } from './onboarding.js';

let session = null;
let plans = [];
let currentUser = null;
// 侧边栏分组手动展开/收起意图（跨路由记忆）：未手动操作过的分组，激活所在组自动展开
const navGroupIntent = new Map();

async function refresh() {
  const out = await api.state();
  session = out.session;
  plans = out.plans || [];
  currentUser = out.user;
  // 本地记录的活动计划若已不存在，则跟随服务端默认（最近更新）
  const active = getActivePlanId();
  if (active && !plans.some((p) => p.id === active)) {
    setActivePlanId(plans[0]?.id || '');
  }
  renderSidebar();
  renderTabbar();
  return session;
}

// 当前应该学习/测验/复盘的阶段：优先进行中，其次第一个未复盘，兜底第一个
function currentStage() {
  if (!session?.plan?.stages?.length) return null;
  const stages = session.plan.stages;
  return (
    stages.find((s) => s.status === 'learning') ||
    stages.find((s) => s.status === 'pending') ||
    stages.find((s) => s.status === 'tested') ||
    stages[0]
  );
}

// 移动端一级页宫格（hub.js）的上下文：与侧边栏同一套 stage/stageReady 判定
function hubCtx() {
  return {
    session,
    stage: currentStage(),
    stageReady: Boolean(session?.plan?.stages?.length),
    navigate
  };
}

function renderSidebar() {
  const sidebar = document.getElementById('sidebar');
  const hash = location.hash || '#/home';
  const loggedIn = Boolean(getToken());
  document.getElementById('compact-brand').hidden = !loggedIn || !hash.startsWith('#/home');
  // 分组激活判定（用于「默认折叠 + 激活组自动展开」）
  const inLoop = (h) => ['#/dashboard', '#/stages', '#/plan', '#/learn', '#/quiz'].some((p) => h.startsWith(p));
  const inReview = (h) => ['#/review', '#/experiences'].some((p) => h.startsWith(p));
  const inMine = (h) => ['#/home', '#/me', '#/new-plan', '#/clarify', '#/diagnosis'].some((p) => h.startsWith(p));
  const inAssets = (h) => h.startsWith('#/assets');
  // 额度悬浮窗跟随登录态显隐（悬浮窗本体挂在 body 上，不随侧边栏重渲染丢失）
  setQuotaWidgetVisible(loggedIn);
  // 免登录体验横幅：游客常驻顶部明示额度（挂在 body 上，非游客自动移除）
  syncGuestBanner(currentUser);

  const themeBtn = `<button class="theme-toggle" id="btn-theme" title="切换深色/浅色模式">${getTheme() === 'dark' ? '☀️' : '🌙'}</button>`;

  if (!loggedIn) {
    sidebar.innerHTML = `
      <div class="logo">
        <div class="logo-badge">${kanshan("greet", 38, "logo-mascot", "刘看山")}</div>
        <div>
          <div class="logo-name">${APP_NAME}</div>
          <div class="logo-sub">AI 学习路径规划</div>
        </div>
        ${themeBtn}
      </div>
      <div style="margin-top:auto;padding:10px;font-size:12px;color:var(--ink-3);">
        未登录 · 请先注册或登录
      </div>`;
    bindTheme();
    return;
  }

  const stage = currentStage();
  const stageReady = Boolean(session?.plan?.stages?.length);
  const navItem = (href, icon, label, { disabled = false, active = false, badge = '', cls = '' } = {}) => `
    <a class="nav-item ${cls} ${active ? 'active' : ''} ${disabled ? 'is-disabled' : ''}" href="${disabled ? 'javascript:void(0)' : href}"
       ${disabled ? 'aria-disabled="true" tabindex="-1" title="先生成学习路径后可用"' : ''}
       ${active && !disabled ? 'aria-current="page"' : ''}>
      <span class="icon" aria-hidden="true">${icon}</span>${label}${badge ? `<span class="nav-badge">${badge}</span>` : ''}
    </a>`;

  const expCount = session?.experiences?.length || 0;
  const stageLabel = stage ? `· ${esc(stage.name.length > 6 ? `${stage.name.slice(0, 6)}…` : stage.name)}` : '';
  const activePlan = plans.find((p) => p.id === (getActivePlanId() || plans[0]?.id)) || plans[0] || null;

  // 可折叠分组：默认全部折叠（激活所在组自动展开）；手动展开/收起跨路由记忆。
  // 「展开/收起」小按钮与组标题同体（同一个 <summary>，点击标题任意位置都生效）
  const navGroup = (key, name, items, isActive) => {
    const open = navGroupIntent.has(key) ? navGroupIntent.get(key) : isActive;
    return `
    <details class="nav-group-wrap" data-group="${key}" ${open ? 'open' : ''}>
      <summary class="nav-group" title="点击${open ? '收起' : '展开'}「${name}」">
        <span class="nav-group-name">${name}</span>
        <span class="nav-toggle-chip">${open ? '收起' : '展开'}</span>
      </summary>
      <div class="nav-group-items">${items}</div>
    </details>`;
  };

  // 计划切换器：当前计划名可点开下拉，快速切换/管理（放在 Logo 下方一级位置，
  // 不再埋进「我的计划」折叠组——分组默认折叠后切换入口必须常驻可见）
  const planSwitcher = plans.length
    ? `
    <details class="plan-switcher">
      <summary title="切换学习计划">
        <span class="ps-icon">🗂️</span>
        <span class="ps-name">${esc(activePlan?.title || '选择计划')}</span>
        <span class="ps-arrow">▾</span>
      </summary>
      <div class="ps-menu">
        ${plans
          .map(
            (p) => `
          <button class="ps-item ${activePlan?.id === p.id ? 'current' : ''}" data-plan-id="${esc(p.id)}">
            <span class="ps-dot"></span>${esc(p.title)}
          </button>`
          )
          .join('')}
        <a class="ps-manage" href="#/home">管理我的计划 →</a>
      </div>
    </details>`
    : `
    <a class="plan-switcher empty" href="#/home">
      <span class="ps-icon">🗂️</span><span class="ps-name">创建第一个计划</span>
    </a>`;

  sidebar.innerHTML = `
    <div class="side-scroll">
      <div class="logo">
        <div class="logo-badge">${kanshan("greet", 38, "logo-mascot", "刘看山")}</div>
        <div>
          <div class="logo-name">${APP_NAME}</div>
          <div class="logo-sub">AI 学习路径规划</div>
        </div>
        ${themeBtn}
      </div>
      <div class="side-switch">
        <div class="side-switch-label">切换计划</div>
        ${planSwitcher}
      </div>
      ${navGroup('loop', '学习闭环', [
        navItem('#/dashboard', '📊', '数据看板', { active: hash.startsWith('#/dashboard'), disabled: !session?.plan }),
        navItem('#/stages', '📋', '阶段详情', { active: hash.startsWith('#/stages') || (hash.startsWith('#/plan') && !hash.startsWith('#/plan/edit')), disabled: !session?.plan }),
        // 编辑路由下标出所在位置：「阶段详情 → ✎ 编辑计划」子项（树形引导线）
        ...(hash.startsWith('#/plan/edit') ? [navItem('#/plan/edit', '✎', '编辑计划', { active: true, cls: 'nav-sub' })] : []),
        navItem(stage ? `#/learn/${stage.id}` : '#/home', '📖', `笔记及学习${stageLabel}`, { active: hash.startsWith('#/learn'), disabled: !stageReady }),
        navItem(stage ? `#/quiz/${stage.id}` : '#/home', '✏️', `测验${stageLabel}`, { active: hash.startsWith('#/quiz'), disabled: !stageReady })
      ].join(''), inLoop(hash))}
      ${navGroup('review', '复盘与调整', [
        navItem(stage ? `#/review/${stage.id}` : '#/home', '🔁', `阶段复盘${stageLabel}`, { active: hash.startsWith('#/review'), disabled: !(stage && ['tested', 'reviewed'].includes(stage.status)) }),
        navItem('#/experiences', '🗄️', '经验库', { active: hash.startsWith('#/experiences'), badge: expCount || '' })
      ].join(''), inReview(hash))}
      ${navGroup('mine', '我的计划', [
        navItem('#/home', '🗂️', '管理我的计划', { active: hash.startsWith('#/home'), badge: plans.length || '' })
      ].join(''), inMine(hash))}
      ${navGroup('assets', '资产（激励系统）', [
        navItem('#/assets/map', '🗺️', '学习地图', { active: hash.startsWith('#/assets/map'), disabled: !session?.plan }),
        navItem('#/assets/album', '📷', '相册', { active: hash.startsWith('#/assets/album') })
      ].join(''), inAssets(hash))}
    </div>
    <div class="user-block ${hash.startsWith('#/me') ? 'is-active' : ''}" id="user-block">
      <a class="user-profile-link" href="#/me" aria-label="我的主页" ${hash.startsWith('#/me') ? 'aria-current="page"' : ''}>
      <div class="avatar">${currentUser?.avatarUrl ? `<img class="avatar-img" src="${esc(currentUser.avatarUrl)}" alt="" referrerpolicy="no-referrer" />` : esc((currentUser?.nickname || currentUser?.username || '？').slice(0, 1).toUpperCase())}</div>
      <div class="info">
        <div class="name">${esc(currentUser?.nickname || currentUser?.username || '')}</div>
        <div class="id">@${esc(currentUser?.username || '')}</div>
      </div>
      </a>
      <button id="btn-logout" aria-label="退出登录">⎋</button>
    </div>
    <div class="sidebar-foot">
      2026 知乎黑客松 S3 · Demo<br/>
      AI by DeepSeek · 刘看山形象 © 知乎（Demo 非商用）
    </div>`;

  // 分组折叠状态同步：chip 文案随开合切换，手动意图记入 navGroupIntent（跨路由保留）
  sidebar.querySelectorAll('.nav-group-wrap').forEach((d) => {
    const key = d.dataset.group;
    d.addEventListener('toggle', () => {
      const chip = d.querySelector('.nav-toggle-chip');
      if (chip) chip.textContent = d.open ? '收起' : '展开';
      navGroupIntent.set(key, d.open);
    });
  });

  sidebar.querySelector('#btn-logout').addEventListener('click', logout);
  // 计划切换器：点选计划即切换活动计划并刷新当前视图
  sidebar.querySelectorAll('.ps-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.planId;
      if (id === getActivePlanId()) {
        sidebar.querySelector('.plan-switcher').removeAttribute('open');
        return;
      }
      setActivePlanId(id);
      const p = plans.find((x) => x.id === id);
      toast(`已切换到「${p?.title || '计划'}」`, 'ok');
      sidebar.querySelector('.plan-switcher').removeAttribute('open');
      await refresh();
      route();
    });
  });
  bindTheme();
}

function renderTabbar() {
  const bar = document.getElementById('tabbar');
  if (!bar) return;
  if (!getToken()) {
    bar.hidden = true;
    return;
  }
  const hash = location.hash || '#/home';
  const tab = (href, icon, label, match) => `
    <a class="tabbar-item ${match(hash) ? 'active' : ''}" href="${href}" ${match(hash) ? 'aria-current="location"' : ''}>
      <span class="ticon" aria-hidden="true">${icon}</span><span>${label}</span>
    </a>`;
  // 显示与否交给 CSS 媒体查询（仅窄屏显示），避免行内样式在桌面端误显示
  bar.hidden = false;
  // 四个一级 Tab 对齐桌面侧边栏分组；一级页（学习闭环/资产）以宫格图标直达各二级页面
  bar.innerHTML = `
    ${tab('#/home', '🗂️', '首页', (h) => ['#/home', '#/new-plan', '#/clarify', '#/diagnosis'].some((p) => h.startsWith(p)))}
    ${tab('#/loop', '🔁', '学习闭环', (h) => ['#/loop', '#/dashboard', '#/stages', '#/plan', '#/learn', '#/quiz', '#/review', '#/experiences'].some((p) => h.startsWith(p)))}
    ${tab('#/assets/hub', '🎒', '资产', (h) => h.startsWith('#/assets'))}
    ${tab('#/me', '👤', '我的', (h) => h.startsWith('#/me'))}`;
}

async function logout() {
  try {
    await authApi.logout();
  } catch {
    /* 即使登出接口失败也清除本地凭证 */
  }
  setToken('');
  setActivePlanId('');
  session = null;
  plans = [];
  currentUser = null;
  toast('已退出登录', 'ok');
  location.hash = '#/auth';
}

function bindTheme() {
  document.getElementById('btn-theme')?.addEventListener('click', () => {
    toggleTheme();
    route(); // 重渲染当前视图，图表与编辑器跟随主题
  });
}

function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

/* ---- 全局返回：应用内导航栈 + 返回胶囊 ----
   只记录登录后的真实视图跳转（auth 守卫与 location.replace 的中转不记）；
   返回时弹出栈顶，栈空兜底回首页；回退本身不压栈，避免来回振荡 */
const navStack = [];
let lastHash = '';
let backBtn = null;

function goBack() {
  const prev = navStack.pop() || '#/home';
  lastHash = '';
  navigate(prev);
}

function updateBackBtn() {
  if (!backBtn) return;
  const view = (location.hash || '#/home').replace('#/', '').split('/')[0].split('?')[0];
  const show = getToken() && view !== 'home' && view !== 'auth';
  backBtn.hidden = !show;
}

function initGlobalBack() {
  backBtn = document.createElement('button');
  backBtn.id = 'global-back';
  backBtn.className = 'global-back';
  backBtn.type = 'button';
  backBtn.title = '返回上一页';
  backBtn.textContent = '← 返回';
  backBtn.addEventListener('click', goBack);
  document.getElementById('app-return').prepend(backBtn);
  updateBackBtn();
}

async function route() {
  const hash = location.hash || '#/home';
  const parts = hash.replace('#/', '').split('/');
  // 剥离首段里的 query（如 #/auth?zlogin=…）：view 必须只含视图名，
  // 否则带参回跳（知乎登录回调）会被登录守卫误判为未知视图、把参数整个抹掉
  const view = (parts[0] || 'home').split('?')[0] || 'home';
  const arg = parts[1];
  const main = document.getElementById('main');
  updateBackBtn();
  // 知乎登录回跳（#/auth?zlogin=… 换发 token｜?oauth=error 展示失败原因）：已持有 token 时也必须放行到登录页。
  // 游客 localStorage 里留着体验 token，若被登录守卫弹回首页，一次性登录码就被丢弃，永远停在游客态
  const oauthBack = view === 'auth' && /(?:^|&)(?:zlogin=|oauth=error)/.test((parts[0] || '').split('?')[1] || '');

  // 登录守卫：未登录一律去登录页；已登录访问 #/auth 则回首页（知乎登录回跳除外，见上）
  if (!getToken()) {
    setTutorContext(null);
    if (view !== 'auth') {
      location.replace('#/auth');
      return;
    }
    main.dataset.view = 'auth';
    renderAuth();
    renderSidebar();
    renderTabbar();
    return;
  }
  if (view === 'auth' && !oauthBack) {
    location.replace('#/home');
    return;
  }
  main.dataset.view = view === 'assets' ? (arg || 'map')
    : view === 'plan' && arg === 'edit' ? 'plan-edit' : view;

  // 记录应用内导航轨迹（返回按钮用）：中转替换跳转不经过这里；
  // 知乎登录回跳页是一次性中转页，登录码单次有效，回退到它只会换来「登录码已过期」，同样不入栈
  if (lastHash && lastHash !== hash && !oauthBack) {
    navStack.push(lastHash);
    if (navStack.length > 40) navStack.shift();
  }
  lastHash = oauthBack ? '' : hash;

  // 每次路由都拉取最新状态，避免会话变更后使用旧数据渲染
  try {
    await refresh();
  } catch (err) {
    console.error('加载状态失败', err);
  }
  if (!getToken() || ((location.hash || '').startsWith('#/auth') && !oauthBack)) return;
  setTutorContext(session);
  // 新手指南：首次注册 / 登录后自动展示一次（服务端按账号记录，可在「我的」页回看）
  maybeShowOnboarding(currentUser);

  try {
    switch (view) {
      case 'auth':
        // 仅知乎登录回跳会走到这里（其余 #/auth 已被登录守卫转回首页）
        renderAuth();
        break;
      case 'home':
        renderHome(session, plans, navigate, refresh);
        break;
      case 'new-plan':
        renderPlanNew(navigate);
        break;
      case 'clarify':
        renderClarifyPage(navigate);
        break;
      case 'diagnosis':
        renderDiagnosis(session, navigate);
        break;
      case 'plan':
        // #/plan/edit[/<stageId>] → 可视化编辑计划；其余为路径总览
        if (arg === 'edit') renderPlanEdit(session, navigate, refresh);
        else renderPlan(session, navigate, refresh);
        break;
      case 'stages':
        renderStages(session, navigate, refresh);
        break;
      case 'learn':
        renderLearn(session, navigate, refresh, arg);
        break;
      case 'quiz':
        renderQuiz(session, navigate, refresh, arg);
        break;
      case 'review':
        renderReview(session, navigate, refresh, arg);
        break;
      case 'experiences':
        renderExperiences(session);
        break;
      case 'dashboard':
        renderDashboard(session, navigate);
        break;
      case 'adjust':
        // 调整面板已并入「阶段详情」
        location.replace('#/stages');
        return;
      case 'loop':
        // 移动端一级页：学习闭环宫格（图标直达桌面侧边栏各页面）
        renderHub('loop', hubCtx());
        break;
      case 'assets':
        if (arg === 'album') renderAlbum(session);
        else if (arg === 'hub') renderHub('assets', hubCtx()); // 移动端一级页：资产宫格
        else renderMapPage(session, navigate, refresh);
        break;
      case 'me':
        renderMe(currentUser, session, navigate);
        break;
      default:
        main.innerHTML = '<div class="card chart-empty">页面不存在</div>';
    }
  } catch (err) {
    console.error(err);
    main.innerHTML = `<div class="card chart-empty">页面渲染出错：${esc(err.message)}</div>`;
  }
  renderSidebar();
  renderTabbar();
}

async function boot() {
  initTheme();
  document.getElementById('app-return').insertAdjacentHTML('afterbegin',
    `<span class="compact-brand" id="compact-brand" hidden>${kanshan('idle', 24, '', '')}<span>${APP_NAME}</span></span>`);
  initTutor();
  initGlobalBack();
  if (!getToken() && !location.hash) location.replace('#/auth');
  document.querySelector('.skip-link').addEventListener('click', (event) => {
    event.preventDefault();
    document.getElementById('main').focus();
  });
  window.addEventListener('hashchange', async () => {
    const targetHash = location.hash;
    await route();
    if (location.hash === targetHash && !document.querySelector('.ob-mask')) {
      document.getElementById('main').focus();
    }
  });
  await route();
}

boot();
