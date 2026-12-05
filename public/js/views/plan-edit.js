// 编辑计划：草稿式可视化编辑器（三步指引版面）。
// ① 左栏只导航（点选阶段，增删排序收进「⋯」菜单）；② 右栏编辑所选阶段的一切（名称/目标/周期/知识点）；
// ③ 底部常驻保存条（未修改时安静置灰，有修改时琥珀描边并写明改了什么）。
// 改动先留在草稿里，点「保存修改」整份提交到 /api/plan/edit（服务端按 id diff 成变更集后统一落地）；可整体放弃。
// 版面方案见 docs/编辑计划页-版面优化方案.md
import { api } from '../api.js';
import { el, esc, toast, showOverlay, hideOverlay, stageStatusChip, masteryLevel, kanshan, isCoarse } from '../ui.js';
import { openTutor } from '../tutor.js';

let seq = 0;
const tmpId = (prefix) => `${prefix}-${Date.now().toString(36)}${(seq += 1)}`;
const n = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
// 只比较会落库的字段，判断草稿是否真的改了
const fingerprint = (stages) =>
  JSON.stringify(stages.map((s) => [s.id, n(s.name), String(s.goal || ''), Number(s.weeks), s.topics.map((t) => [t.id, n(t.name), Number(t.hours), String(t.why || '')])]));

/* ---- 离开前的未保存提醒：站内链接（捕获阶段）+ 关闭 / 刷新 ---- */
let guard = null;
function attachGuard(isDirty) {
  detachGuard();
  const onClick = (e) => {
    const a = e.target.closest('a[href^="#/"]');
    if (!a || !isDirty()) return;
    if (!window.confirm('还有没保存的修改，确定离开吗？')) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onUnload = (e) => {
    if (!isDirty()) return;
    e.preventDefault();
    e.returnValue = '';
  };
  document.addEventListener('click', onClick, true);
  window.addEventListener('beforeunload', onUnload);
  guard = () => {
    document.removeEventListener('click', onClick, true);
    window.removeEventListener('beforeunload', onUnload);
  };
}
function detachGuard() {
  if (guard) {
    guard();
    guard = null;
  }
}

/* ---- 编辑页的模块级监听：点空白收起菜单 / 菜单打开时滚入视野 / Ctrl+S 保存
   全部在离开编辑页时移除，避免跨路由累积 ---- */
let menuCloser = null;
let menuToggler = null;
let keyHandler = null;
function attachPageExtras(getSave) {
  detachPageExtras();
  menuCloser = (e) => {
    if (!e.target.closest('.pe-menu')) {
      document.querySelectorAll('details.pe-menu[open]').forEach((d) => {
        d.open = false;
      });
    }
  };
  document.addEventListener('click', menuCloser, true);
  // 双栏改为内部滚动后，菜单贴着滚动容器边缘会被裁切：打开时滚到最近可视位置
  menuToggler = (e) => {
    if (e.target.matches?.('details.pe-menu') && e.target.open) {
      e.target.scrollIntoView({ block: 'nearest' });
    }
  };
  document.addEventListener('toggle', menuToggler, true);
  keyHandler = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      getSave()();
    }
  };
  document.addEventListener('keydown', keyHandler);
}
function detachPageExtras() {
  if (menuCloser) {
    document.removeEventListener('click', menuCloser, true);
    menuCloser = null;
  }
  if (menuToggler) {
    document.removeEventListener('toggle', menuToggler, true);
    menuToggler = null;
  }
  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler);
    keyHandler = null;
  }
  document.getElementById('main')?.classList.remove('main-wide');
}
// 路由离开编辑页后解除提醒与监听
window.addEventListener('hashchange', () => {
  if (!location.hash.startsWith('#/plan/edit')) {
    detachGuard();
    detachPageExtras();
  }
});

// 新手引导只出现一次（P1：可用「? 使用帮助」回看）
const GUIDE_KEY = 'pe_guide_seen_v1';

/* ---- P2：三步聚光灯引导（遮罩 + 高亮 ①②③），首次进入自动播放，「? 使用帮助」可回看 ---- */
function runSpotlight(page, onDone) {
  const steps = [
    { sel: '#pe-stages', title: '① 先选一个阶段', tip: '在左侧列表点一下要调整的阶段；「添加阶段」在列表末尾，增删、排序藏在卡片的「⋯」里。' },
    { sel: '#pe-topics', title: '② 调整这个阶段', tip: '改名、目标、学习周期直接点进去改；知识点卡片可以拖动排序，拖到左栏某个阶段上就是移过去；移动、删除也在「⋯」里。' },
    { sel: '#pe-savebar', title: '③ 保存才生效', tip: '改动先留在草稿，点「保存修改」落地（也可以按 Ctrl / Cmd + S）；改错了就「放弃修改」。' }
  ];
  document.body.style.overflow = 'hidden'; // 引导期间锁定页面滚动，保证高亮位置准确
  const mask = el(`
    <div class="pe-spot">
      <div class="pe-spot-hole"></div>
      <div class="pe-spot-tip">
        <b class="pe-spot-title"></b>
        <p class="pe-spot-text"></p>
        <div class="pe-spot-btns">
          <button class="pe-spot-skip" data-s="skip" type="button">跳过引导</button>
          <button class="btn btn-primary btn-sm pe-spot-next" data-s="next" type="button">下一步</button>
        </div>
      </div>
    </div>`);
  const onResize = () => place();
  const done = () => {
    mask.remove();
    window.removeEventListener('resize', onResize);
    document.body.style.overflow = '';
    if (onDone) onDone();
  };
  let idx = 0;
  const place = () => {
    const hole = mask.querySelector('.pe-spot-hole');
    const tip = mask.querySelector('.pe-spot-tip');
    const target = page.querySelector(steps[idx].sel);
    if (!target) {
      done();
      return;
    }
    const r = target.getBoundingClientRect();
    hole.style.left = `${Math.max(4, r.left - 6)}px`;
    hole.style.top = `${Math.max(4, r.top - 6)}px`;
    hole.style.width = `${r.width + 12}px`;
    hole.style.height = `${Math.min(r.height + 12, innerHeight - 8)}px`;
    tip.querySelector('.pe-spot-title').textContent = steps[idx].title;
    tip.querySelector('.pe-spot-text').textContent = steps[idx].tip;
    mask.querySelector('.pe-spot-next').textContent = idx === steps.length - 1 ? '开始编辑' : '下一步';
    mask.querySelector('.pe-spot-skip').style.visibility = idx === steps.length - 1 ? 'hidden' : '';
    const below = r.bottom + 130 < innerHeight;
    tip.style.top = below ? `${r.bottom + 14}px` : '';
    tip.style.bottom = below ? '' : `${Math.max(10, innerHeight - r.top + 14)}px`;
    tip.style.left = `${Math.max(12, Math.min(r.left, innerWidth - 410))}px`;
  };
  mask.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    if (b.dataset.s === 'next') {
      idx += 1;
      if (idx >= steps.length) {
        done();
        return;
      }
      place();
    } else {
      done();
    }
  });
  window.addEventListener('resize', onResize);
  document.body.appendChild(mask);
  place();
}

export function renderPlanEdit(session, navigate, refresh) {
  const main = document.getElementById('main');
  const plan = session?.plan;
  if (!plan?.stages?.length) {
    navigate('#/stages');
    return;
  }
  detachGuard();
  attachPageExtras(() => save);

  const original = plan.stages;
  const draft = structuredClone(original);
  for (const s of draft) {
    s.goal = s.goal || '';
    s.topics = (s.topics || []).map((t) => ({ ...t, why: t.why || '' }));
  }
  let selectedId = location.hash.split('/')[3] || draft[0].id;
  if (!draft.some((s) => s.id === selectedId)) selectedId = draft[0].id;
  let clean = false; // 保存成功后置 true：随后的跳转不再提醒
  let saving = false;
  let suggestPanel = null; // { stageId, topics: [{ name, hours, why, checked }] }
  let addFormOpen = false; // 「＋ 添加知识点」展开的小表单
  let dragInfo = null; // { topicId, fromStageId } 拖拽中的知识点
  const baseFp = fingerprint(original);
  const isDirty = () => !clean && fingerprint(draft) !== baseFp;
  attachGuard(isDirty);

  let guideSeen = true;
  try {
    guideSeen = Boolean(localStorage.getItem(GUIDE_KEY));
  } catch {
    guideSeen = true;
  }

  main.innerHTML = '';
  main.classList.add('main-wide'); // 编辑路由放宽主栏到 1360px，大屏两栏更宽裕（离开时在 detachPageExtras 还原）
  const page = el(`
    <div class="pe-page">
      <div class="page-head">
        <h1>✏️ 编辑计划
          <span class="chip chip-gray">${esc(plan.title)}</span>
          <span class="page-actions">
            <a class="btn btn-ghost btn-sm" href="#/stages">← 返回阶段详情</a>
            <button class="pe-help" id="pe-help" type="button">? 使用帮助</button>
            <button class="btn btn-ghost btn-sm" id="pe-tutor" type="button">💬 跟看山说想怎么改</button>
          </span>
        </h1>
        <ol class="pe-steps">
          <li>① 左侧选一个阶段</li>
          <li class="pe-step-arrow">→</li>
          <li>② 右侧调整目标、学时和知识点</li>
          <li class="pe-step-arrow">→</li>
          <li>③ 点底部「保存修改」生效</li>
        </ol>
      </div>
      <div class="pe-layout">
        <aside class="card pe-stages" id="pe-stages"></aside>
        <section class="card pe-topics" id="pe-topics"></section>
      </div>
      <div class="pe-savebar" id="pe-savebar">
        <span class="pe-summary" id="pe-summary">还没有修改 · 改动先留在草稿里，保存后才会生效</span>
        <button class="btn" id="pe-discard" disabled>放弃修改</button>
        <button class="btn btn-primary" id="pe-save" disabled>💾 保存修改</button>
      </div>
    </div>`);
  main.appendChild(page);

  const stagesBox = page.querySelector('#pe-stages');
  const topicsBox = page.querySelector('#pe-topics');
  const summaryEl = page.querySelector('#pe-summary');
  const saveBtn = page.querySelector('#pe-save');
  const discardBtn = page.querySelector('#pe-discard');

  page.querySelector('#pe-help').addEventListener('click', () => runSpotlight(page, () => {
    try {
      localStorage.setItem(GUIDE_KEY, '1');
    } catch {
      /* 忽略 */
    }
  }));
  page.querySelector('#pe-tutor').addEventListener('click', () => openTutor('我想调整这个计划：'));
  if (!guideSeen) runSpotlight(page, () => {
    try {
      localStorage.setItem(GUIDE_KEY, '1');
    } catch {
      /* 忽略 */
    }
  });

  const sel = () => draft.find((s) => s.id === selectedId) || draft[0];
  const stageHours = (s) => s.topics.reduce((a, t) => a + Number(t.hours || 0), 0);
  const newTopic = (name, hours = 2, why = '') => ({ id: tmpId('nt'), name, hours: Number(hours) || 2, why, mastery: 0 });

  // 单个阶段相对已保存版本是否有改动（左栏琥珀圆点用；纯顺序调整不点亮）
  const stageDirty = (s) => {
    const os = original.find((o) => o.id === s.id);
    if (!os) return true;
    const tp = (x) => JSON.stringify(x.topics.map((t) => [n(t.name), Number(t.hours), String(t.why || '')]));
    return n(s.name) !== n(os.name) || String(s.goal || '') !== String(os.goal || '') || Number(s.weeks) !== Number(os.weeks) || tp(s) !== tp(os);
  };

  /* ---- 「⋯」菜单 ---- */
  const stageMenu = (s, i) => `
    <details class="pe-menu">
      <summary title="更多操作">⋯</summary>
      <div class="pe-menu-list">
        <button data-act="up" ${i === 0 ? 'disabled' : ''}>↑ 上移</button>
        <button data-act="down" ${i === draft.length - 1 ? 'disabled' : ''}>↓ 下移</button>
        <button data-act="insert" data-after="${esc(s.id)}">＋ 在后面插入阶段</button>
        <button class="danger" data-act="del" ${draft.length <= 1 ? 'disabled' : ''}>🗑 删除阶段</button>
      </div>
    </details>`;
  const topicMenu = (i, len, others) => `
    <details class="pe-menu">
      <summary title="更多操作">⋯</summary>
      <div class="pe-menu-list">
        <button data-act="up" ${i === 0 ? 'disabled' : ''}>↑ 上移</button>
        <button data-act="down" ${i === len - 1 ? 'disabled' : ''}>↓ 下移</button>
        ${others.length ? `<details class="pe-submenu"><summary>↗ 移到其他阶段</summary><div class="pe-sub-list">${others.map((o) => `<button data-act="move" data-to="${esc(o.id)}">${esc(o.name)}</button>`).join('')}</div></details>` : ''}
        <button class="danger" data-act="del" ${len <= 1 ? 'disabled' : ''}>🗑 删除知识点</button>
      </div>
    </details>`;

  /* ---- 改动摘要（与已保存版本按 id 对比） ---- */
  function summarize() {
    let stMod = 0;
    let stAdd = 0;
    let stDel = 0;
    let add = 0;
    let mod = 0;
    let del = 0;
    let moved = 0;
    const oStages = new Map(original.map((s) => [s.id, s]));
    const oTopics = new Map();
    for (const s of original) for (const t of s.topics) oTopics.set(t.id, { ...t, stageId: s.id });
    const dIds = new Set();
    for (const s of draft) {
      dIds.add(s.id);
      const os = oStages.get(s.id);
      if (!os) stAdd += 1;
      else if (n(s.name) !== n(os.name) || String(s.goal || '') !== (os.goal || '') || Number(s.weeks) !== Number(os.weeks)) stMod += 1;
      for (const t of s.topics) {
        dIds.add(t.id);
        const ot = oTopics.get(t.id);
        if (!ot) {
          add += 1;
          continue;
        }
        if (ot.stageId !== s.id) moved += 1;
        if (n(t.name) !== n(ot.name) || Number(t.hours) !== Number(ot.hours) || String(t.why || '') !== (ot.why || '')) mod += 1;
      }
    }
    for (const [id, ot] of oTopics) if (!dIds.has(id) && draft.some((s) => s.id === ot.stageId)) del += 1;
    for (const [id] of oStages) if (!dIds.has(id)) stDel += 1;
    const parts = [];
    if (stMod || stAdd || stDel) parts.push(`<b>阶段</b> ${[stMod ? `改 ${stMod}` : '', stAdd ? `增 ${stAdd}` : '', stDel ? `删 ${stDel}` : ''].filter(Boolean).join(' · ')}`);
    if (add || mod || del || moved) parts.push(`<b>知识点</b> ${[add ? `新增 ${add}` : '', mod ? `修改 ${mod}` : '', del ? `删除 ${del}` : '', moved ? `移动 ${moved}` : ''].filter(Boolean).join(' · ')}`);
    return parts.length ? parts.join(' ｜ ') : '已修改';
  }

  function updateBar() {
    const dirty = isDirty();
    saveBtn.disabled = !dirty || saving;
    discardBtn.disabled = !dirty;
    summaryEl.innerHTML = dirty ? `未保存：${summarize()}` : '还没有修改 · 改动先留在草稿里，保存后才会生效';
    page.classList.toggle('is-dirty', dirty);
  }

  /* ---- ① 左栏：只导航（点选阶段，增删排序在「⋯」里） ---- */
  function renderStages() {
    stagesBox.innerHTML = `
      <h3><span class="pe-bn">①</span> 阶段 · 共 ${draft.length} 个</h3>
      ${draft
        .map(
          (s, i) => `
        <div class="pe-stage ${s.id === selectedId ? 'sel' : ''}" data-id="${esc(s.id)}">
          <span class="pe-no">${i + 1}</span>
          <div class="pe-stage-main">
            <div class="pe-stage-name">${esc(s.name) || '未命名阶段'}${stageDirty(s) ? '<span class="pe-dot" title="这个阶段有未保存的修改"></span>' : ''}</div>
            <div class="pe-stage-meta">${s.topics.length} 个知识点 · ${stageHours(s)} 小时 · ${s.weeks} 周 ${stageStatusChip(s.status)}</div>
          </div>
          ${stageMenu(s, i)}
        </div>`
        )
        .join('')}
      <button class="btn btn-ghost btn-sm pe-stage-add" data-act="addstage" ${draft.length >= 8 ? 'disabled' : ''}>＋ 添加阶段${draft.length >= 8 ? '（已达 8 个上限）' : ''}</button>`;
  }

  stagesBox.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    const act = btn?.dataset.act;
    if (act === 'addstage') {
      if (draft.length >= 8) {
        toast('阶段最多 8 个', 'err');
        return;
      }
      const st = { id: tmpId('ns'), name: `新阶段 ${draft.length + 1}`, goal: '', weeks: 1, status: 'pending', topics: [newTopic('新知识点')] };
      draft.push(st);
      selectedId = st.id;
      suggestPanel = null;
      rerender();
      return;
    }
    if (act === 'insert') {
      if (draft.length >= 8) {
        toast('阶段最多 8 个', 'err');
        return;
      }
      const after = draft.findIndex((s) => s.id === btn.dataset.after);
      const st = { id: tmpId('ns'), name: `新阶段 ${draft.length + 1}`, goal: '', weeks: 1, status: 'pending', topics: [newTopic('新知识点')] };
      draft.splice(after + 1, 0, st);
      selectedId = st.id;
      suggestPanel = null;
      rerender();
      return;
    }
    const stageEl = e.target.closest('.pe-stage');
    if (!stageEl) return;
    const id = stageEl.dataset.id;
    const i = draft.findIndex((s) => s.id === id);
    if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= draft.length) return;
      [draft[i], draft[j]] = [draft[j], draft[i]];
      rerender();
      return;
    }
    if (act === 'del') {
      if (draft.length <= 1) return;
      const st = draft[i];
      const warn = st.status && st.status !== 'pending' ? '这个阶段已经有学习记录，笔记、测验、复盘会一并删除。' : '';
      if (!window.confirm(`${warn}确定删除阶段「${st.name}」吗？（保存后生效）`)) return;
      draft.splice(i, 1);
      if (selectedId === id) selectedId = draft[Math.min(i, draft.length - 1)].id;
      suggestPanel = null;
      rerender();
      return;
    }
    // 菜单内的非操作点击（如展开submenu）不算选中
    if (id !== selectedId && !e.target.closest('.pe-menu')) {
      selectedId = id;
      suggestPanel = null;
      addFormOpen = false;
      rerender();
    }
  });

  /* ---- ② 右栏：所选阶段的编辑区 ---- */
  function topicCard(t, i, s, others) {
    const isNew = String(t.id).startsWith('nt-');
    return `
      <div class="pe-topic" data-id="${esc(t.id)}" draggable="true">
        <div class="pe-t-line">
          <input class="pe-input pe-plain pe-t-name" value="${esc(t.name)}" maxlength="40" placeholder="知识点名称" />
          ${isNew ? '<span class="chip chip-blue pe-newtag">新增</span>' : ''}
        </div>
        <div class="pe-t-line meta">
          <span class="pe-hours">预计用时
            <button class="pe-step" data-act="h-" ${Number(t.hours) <= 1 ? 'disabled' : ''}>−</button>
            <span class="pe-hours-n">${Number(t.hours)} 小时</span>
            <button class="pe-step" data-act="h+" ${Number(t.hours) >= 40 ? 'disabled' : ''}>＋</button>
          </span>
          <span class="pe-mastery">掌握度 <b class="${Number(t.mastery) > 0 ? `mc-${masteryLevel(t.mastery)}` : 'pe-dim'}">${t.mastery}%</b></span>
          <span class="flex-sp"></span>
          ${topicMenu(i, s.topics.length, others)}
        </div>
        <input class="pe-input pe-plain pe-t-why" value="${esc(t.why)}" maxlength="80" placeholder="为什么学它（可不填）" />
      </div>`;
  }

  function renderTopics() {
    const s = sel();
    const others = draft.filter((x) => x.id !== s.id);
    topicsBox.innerHTML = `
      <div class="pe-name-row">
        <span class="pe-no">(${draft.indexOf(s) + 1})</span>
        <input class="pe-input pe-plain pe-name" value="${esc(s.name)}" maxlength="24" placeholder="阶段名称" />
        ${stageStatusChip(s.status)}
        <span class="pe-weeks">
          <label>学习周期</label>
          <span class="weeks-stepper"><button class="wk-btn" data-wk="-1" ${s.weeks <= 1 ? 'disabled' : ''}>−</button><span class="wk-n">${s.weeks} 周</span><button class="wk-btn" data-wk="1" ${s.weeks >= 8 ? 'disabled' : ''}>＋</button></span>
          <span class="pe-hint">改后重排日程</span>
        </span>
      </div>
      <div class="pe-field"><label>阶段目标</label><textarea class="pe-input pe-goal" maxlength="120" rows="2" placeholder="这个阶段要学会什么（可不填）">${esc(s.goal)}</textarea></div>
      <div class="pe-sec-head">
        <h3>知识点 · ${s.topics.length} 个 · 共 ${stageHours(s)} 小时</h3>
        <span class="pe-hint">每个阶段至少保留 1 个</span>
        <span class="flex-sp"></span>
        <button class="btn btn-outline btn-sm" id="pe-add-topic">＋ 添加知识点</button>
      </div>
      <div class="pe-ai">
        <span class="pe-ai-face">${kanshan('idle', 40)}</span>
        <span class="pe-ai-tx">不确定该加什么？让看山按阶段目标推荐几个候选</span>
        <button class="btn btn-outline btn-sm" id="pe-suggest" type="button">✦ 让看山推荐</button>
      </div>
      <div id="pe-suggest-panel"></div>
      <div class="pe-table">
        ${s.topics.map((t, i) => topicCard(t, i, s, others)).join('')}
      </div>
      <div class="pe-addform" id="pe-addform" ${addFormOpen ? '' : 'hidden'}>
        <label>名称<input class="pe-input pe-new-name" maxlength="40" placeholder="知识点名称" /></label>
        <label>预计用时<input class="pe-input pe-new-hours" type="number" min="1" max="40" value="2" /></label>
        <div class="row" style="gap:8px;">
          <button class="btn btn-primary btn-sm pe-new-add" type="button">添加</button>
          <button class="btn btn-ghost btn-sm" id="pe-add-cancel" type="button">取消</button>
        </div>
      </div>`;
    if (addFormOpen && !isCoarse()) topicsBox.querySelector('.pe-new-name')?.focus(); // 触屏不自动弹键盘
    if (suggestPanel && suggestPanel.stageId === s.id) renderSuggestPanel(suggestPanel.topics);
  }

  const addNew = () => {
    const s = sel();
    const name = topicsBox.querySelector('.pe-new-name').value.trim();
    if (!name) {
      toast('先写知识点名称', 'err');
      return;
    }
    const hours = Math.max(1, Math.min(40, Number(topicsBox.querySelector('.pe-new-hours').value) || 2));
    if (s.topics.some((t) => n(t.name) === n(name))) {
      toast(`「${s.name}」里已经有「${name}」了`, 'err');
      return;
    }
    s.topics.push(newTopic(name, hours));
    rerender(); // addFormOpen 保持 true：连续添加
    toast(`已加入「${name}」（保存后生效）`, 'ok');
  };

  topicsBox.addEventListener('click', (e) => {
    const s = sel();
    if (e.target.closest('#pe-suggest')) {
      suggest();
      return;
    }
    if (e.target.closest('.pe-new-add')) {
      addNew();
      return;
    }
    if (e.target.closest('#pe-add-topic')) {
      addFormOpen = true;
      rerender();
      return;
    }
    if (e.target.closest('#pe-add-cancel')) {
      addFormOpen = false;
      rerender();
      return;
    }
    const wk = e.target.closest('[data-wk]');
    if (wk) {
      s.weeks = Math.max(1, Math.min(8, Number(s.weeks) + Number(wk.dataset.wk)));
      rerender();
      return;
    }
    const topicEl = e.target.closest('.pe-topic');
    const btn = e.target.closest('button[data-act]');
    if (!topicEl || !btn) return;
    const i = s.topics.findIndex((t) => t.id === topicEl.dataset.id);
    if (i < 0) return;
    const act = btn.dataset.act;
    if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= s.topics.length) return;
      [s.topics[i], s.topics[j]] = [s.topics[j], s.topics[i]];
      rerender();
    } else if (act === 'h-' || act === 'h+') {
      s.topics[i].hours = Math.max(1, Math.min(40, Number(s.topics[i].hours) + (act === 'h+' ? 1 : -1)));
      rerender();
    } else if (act === 'move') {
      const to = draft.find((x) => x.id === btn.dataset.to);
      if (!to) return;
      if (s.topics.length <= 1) {
        toast(`「${s.name}」只剩这一个知识点，不能移走`, 'err');
        return;
      }
      const [t] = s.topics.splice(i, 1);
      to.topics.push(t);
      toast(`「${t.name}」已移到「${to.name}」（保存后生效）`, 'ok');
      rerender();
    } else if (act === 'del') {
      if (s.topics.length <= 1) return;
      const t = s.topics[i];
      if (!window.confirm(`确定删除知识点「${t.name}」吗？（保存后生效）`)) return;
      s.topics.splice(i, 1);
      rerender();
    }
  });
  topicsBox.addEventListener('input', (e) => {
    const s = sel();
    if (e.target.classList.contains('pe-name')) {
      s.name = e.target.value;
      renderStages(); // 左栏名称同步（只重绘左栏，不打断右栏输入焦点）
      updateBar();
      return;
    }
    if (e.target.classList.contains('pe-goal')) {
      s.goal = e.target.value;
      updateBar();
      return;
    }
    const topicEl = e.target.closest('.pe-topic');
    if (!topicEl) return;
    const t = s.topics.find((x) => x.id === topicEl.dataset.id);
    if (!t) return;
    if (e.target.classList.contains('pe-t-name')) t.name = e.target.value;
    else if (e.target.classList.contains('pe-t-why')) t.why = e.target.value;
    updateBar();
  });
  topicsBox.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList.contains('pe-new-name')) {
      e.preventDefault();
      addNew();
    }
  });

  /* ---- 拖拽：知识点卡片拖动排序；拖到左栏某个阶段上 = 移动过去（P2） ---- */
  function moveTopic(topicId, fromStageId, toStageId, beforeId, before) {
    const from = draft.find((x) => x.id === fromStageId);
    const to = draft.find((x) => x.id === toStageId);
    if (!from || !to) return;
    const i = from.topics.findIndex((t) => t.id === topicId);
    if (i < 0) return;
    if (from.id !== to.id && from.topics.length <= 1) {
      toast(`「${from.name}」只剩这一个知识点，不能移走`, 'err');
      return;
    }
    const [t] = from.topics.splice(i, 1);
    let idx = to.topics.findIndex((x) => x.id === beforeId);
    if (idx < 0) idx = to.topics.length;
    if (!before) idx += 1;
    to.topics.splice(idx, 0, t);
    if (from.id !== to.id) toast(`「${t.name}」已移到「${to.name}」（保存后生效）`, 'ok');
    rerender();
  }
  const clearDropMarks = () => {
    page.querySelectorAll('.dragging, .drop-above, .drop-below, .drop-target').forEach((n) => n.classList.remove('dragging', 'drop-above', 'drop-below', 'drop-target'));
  };
  topicsBox.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.pe-topic');
    if (!card) return;
    dragInfo = { topicId: card.dataset.id, fromStageId: sel().id };
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', card.dataset.id);
  });
  topicsBox.addEventListener('dragover', (e) => {
    if (!dragInfo) return;
    const card = e.target.closest('.pe-topic');
    if (!card || card.dataset.id === dragInfo.topicId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = card.getBoundingClientRect();
    const above = e.clientY < r.top + r.height / 2;
    page.querySelectorAll('.pe-topic.drop-above, .pe-topic.drop-below').forEach((n) => n.classList.remove('drop-above', 'drop-below'));
    card.classList.add(above ? 'drop-above' : 'drop-below');
  });
  topicsBox.addEventListener('drop', (e) => {
    if (!dragInfo) return;
    const card = e.target.closest('.pe-topic');
    if (!card || card.dataset.id === dragInfo.topicId) return;
    e.preventDefault();
    const r = card.getBoundingClientRect();
    const above = e.clientY < r.top + r.height / 2;
    moveTopic(dragInfo.topicId, dragInfo.fromStageId, sel().id, card.dataset.id, above);
  });
  topicsBox.addEventListener('dragend', clearDropMarks);
  stagesBox.addEventListener('dragover', (e) => {
    if (!dragInfo) return;
    const st = e.target.closest('.pe-stage');
    if (!st || st.dataset.id === dragInfo.fromStageId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    page.querySelectorAll('.pe-stage.drop-target').forEach((n) => n.classList.remove('drop-target'));
    st.classList.add('drop-target');
  });
  stagesBox.addEventListener('drop', (e) => {
    if (!dragInfo) return;
    const st = e.target.closest('.pe-stage');
    if (!st || st.dataset.id === dragInfo.fromStageId) return;
    e.preventDefault();
    moveTopic(dragInfo.topicId, dragInfo.fromStageId, st.dataset.id, null, false); // 落到阶段末尾
  });
  stagesBox.addEventListener('dragleave', (e) => {
    const st = e.target.closest('.pe-stage');
    if (st) st.classList.remove('drop-target');
  });

  /* ---- 看山推荐候选知识点（不落库） ---- */
  async function suggest() {
    const s = sel();
    const isNew = !original.some((o) => o.id === s.id);
    showOverlay('看山正在想这个阶段还该学什么…', '结合阶段目标和已有知识点推荐');
    try {
      const out = await api.suggestTopics({
        ...(isNew ? { name: s.name, goal: s.goal, weeks: s.weeks } : { stageId: s.id }),
        existing: s.topics.map((t) => t.name)
      });
      hideOverlay();
      suggestPanel = { stageId: s.id, topics: out.topics.map((t) => ({ ...t, checked: true })) };
      renderSuggestPanel(suggestPanel.topics);
    } catch (err) {
      hideOverlay();
      toast(err.message, 'err');
    }
  }

  function renderSuggestPanel(list) {
    const box = topicsBox.querySelector('#pe-suggest-panel');
    if (!list.length) {
      box.innerHTML = '<p class="pe-hint" style="margin-top:8px;">看山觉得这个阶段的知识点已经很齐全了～</p>';
      return;
    }
    box.innerHTML = `
      <div class="card pe-suggest-card">
        <div class="pe-suggest-head"><b>✦ 看山的推荐</b><span class="pe-hint">勾选要加入的，不会和已有的重复</span></div>
        ${list
          .map(
            (t, i) => `
          <label class="pe-cand"><input type="checkbox" data-i="${i}" ${t.checked ? 'checked' : ''} /><b>${esc(t.name)}</b><span class="chip chip-blue">${t.hours} 小时</span><span class="pe-hint">${esc(t.why)}</span></label>`
          )
          .join('')}
        <div class="row" style="gap:8px;margin-top:10px;">
          <button class="btn btn-primary btn-sm" id="pe-cand-add">加入草稿</button>
          <button class="btn btn-ghost btn-sm" id="pe-cand-cancel">都不要</button>
        </div>
      </div>`;
    box.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        list[Number(cb.dataset.i)].checked = cb.checked;
      });
    });
    box.querySelector('#pe-cand-add').addEventListener('click', () => {
      const chosen = list.filter((t) => t.checked);
      if (!chosen.length) {
        toast('先勾选至少一个', 'err');
        return;
      }
      const s = sel();
      for (const t of chosen) s.topics.push(newTopic(t.name, t.hours, t.why));
      suggestPanel = null;
      rerender();
      toast(`已加入 ${chosen.length} 个知识点（保存后生效）`, 'ok');
    });
    box.querySelector('#pe-cand-cancel').addEventListener('click', () => {
      suggestPanel = null;
      box.innerHTML = '';
    });
  }

  /* ---- 本地校验（与服务端同口径） ---- */
  function validateLocal() {
    const issues = [];
    draft.forEach((s, i) => {
      if (!n(s.name)) issues.push(`第 ${i + 1} 个阶段还没有名称`);
      if (!s.topics.length) issues.push(`阶段「${s.name || i + 1}」至少要有一个知识点`);
      const names = new Set();
      for (const t of s.topics) {
        if (!n(t.name)) issues.push(`阶段「${s.name}」里有知识点没有名称`);
        if (names.has(n(t.name))) issues.push(`阶段「${s.name}」里知识点「${n(t.name)}」重名`);
        names.add(n(t.name));
      }
    });
    return issues;
  }

  async function save() {
    if (saving || !isDirty()) return;
    const issues = validateLocal();
    if (issues.length) {
      toast(issues[0], 'err');
      return;
    }
    saving = true;
    updateBar();
    showOverlay('看山正在整理你的修改…', '保存后会自动重排日程');
    try {
      const payload = draft.map((s) => ({
        id: s.id,
        name: n(s.name),
        goal: String(s.goal || '').slice(0, 120),
        weeks: Number(s.weeks),
        topics: s.topics.map((t) => ({ id: t.id, name: n(t.name), hours: Number(t.hours), why: String(t.why || '').slice(0, 80) }))
      }));
      const out = await api.planEdit(payload);
      hideOverlay();
      clean = true;
      toast(`已保存 ${out.applied.length} 处修改`, 'ok');
      if (out.skipped?.length) setTimeout(() => toast(`${out.skipped.length} 处没有生效：${out.skipped[0].reason}`, 'err'), 800);
      await refresh();
      navigate('#/stages');
    } catch (err) {
      hideOverlay();
      saving = false;
      updateBar();
      toast((err.data?.issues || [err.message])[0], 'err');
    }
  }

  saveBtn.addEventListener('click', save);
  discardBtn.addEventListener('click', () => {
    if (!window.confirm('放弃所有未保存的修改？')) return;
    const fresh = structuredClone(original);
    for (const s of fresh) {
      s.goal = s.goal || '';
      s.topics = (s.topics || []).map((t) => ({ ...t, why: t.why || '' }));
    }
    draft.length = 0;
    draft.push(...fresh);
    selectedId = draft.some((s) => s.id === selectedId) ? selectedId : draft[0].id;
    suggestPanel = null;
    addFormOpen = false;
    rerender();
    toast('已放弃修改', 'ok');
  });

  function rerender() {
    renderStages();
    renderTopics();
    updateBar();
  }
  rerender();
}
