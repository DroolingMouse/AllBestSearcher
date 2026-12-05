// 编辑计划：草稿式可视化编辑器。左栏阶段（改名 / 目标 / 周期 / 增删 / 排序），右栏知识点（增删改 / 学时 / 排序 / 跨阶段移动 / 看山推荐）。
// 改动先留在草稿里，点「保存修改」整份提交到 /api/plan/edit（服务端按 id diff 成变更集后统一落地）；可整体放弃。
import { api } from '../api.js';
import { el, esc, toast, showOverlay, hideOverlay, stageStatusChip, masteryLevel } from '../ui.js';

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
// 路由离开编辑页后解除提醒
window.addEventListener('hashchange', () => {
  if (!location.hash.startsWith('#/plan/edit')) detachGuard();
});

export function renderPlanEdit(session, navigate, refresh) {
  const main = document.getElementById('main');
  const plan = session?.plan;
  if (!plan?.stages?.length) {
    navigate('#/stages');
    return;
  }
  detachGuard();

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
  const baseFp = fingerprint(original);
  const isDirty = () => !clean && fingerprint(draft) !== baseFp;
  attachGuard(isDirty);

  main.innerHTML = '';
  const page = el(`
    <div class="stack">
      <div class="page-head">
        <h1>✏️ 编辑计划 · ${esc(plan.title)}
          <span class="page-actions"><span class="chip chip-gray pe-summary" id="pe-summary">还没有修改</span></span>
        </h1>
        <p class="page-sub">按你的想法调整阶段和知识点：改名、改学时、增删、排序、跨阶段移动都可以。改动先留在草稿里，点「保存修改」才会生效；保存后看山会自动重排日程。</p>
      </div>
      <div class="card pe-toolbar">
        <span class="pe-hint">左侧选阶段，右侧改知识点。每个阶段至少保留一个知识点。</span>
        <div class="row" style="gap:8px;flex-wrap:wrap;">
          <a class="btn btn-ghost" href="#/stages">← 返回阶段详情</a>
          <button class="btn" id="pe-discard" disabled>放弃修改</button>
          <button class="btn btn-primary" id="pe-save" disabled>💾 保存修改</button>
        </div>
      </div>
      <div class="pe-layout">
        <aside class="card pe-stages" id="pe-stages"></aside>
        <section class="card pe-topics" id="pe-topics"></section>
      </div>
    </div>`);
  main.appendChild(page);

  const stagesBox = page.querySelector('#pe-stages');
  const topicsBox = page.querySelector('#pe-topics');
  const summaryEl = page.querySelector('#pe-summary');
  const saveBtn = page.querySelector('#pe-save');
  const discardBtn = page.querySelector('#pe-discard');

  const sel = () => draft.find((s) => s.id === selectedId) || draft[0];
  const stageHours = (s) => s.topics.reduce((a, t) => a + Number(t.hours || 0), 0);
  const newTopic = (name, hours = 2, why = '') => ({ id: tmpId('nt'), name, hours: Number(hours) || 2, why, mastery: 0 });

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
    summaryEl.innerHTML = dirty ? summarize() : '还没有修改';
    summaryEl.className = `chip pe-summary ${dirty ? 'chip-amber' : 'chip-gray'}`;
  }

  /* ---- 左栏：阶段 ---- */
  function renderStages() {
    stagesBox.innerHTML = `
      <h3>📦 阶段 <span class="chip chip-gray">${draft.length} / 8</span></h3>
      ${draft
        .map(
          (s, i) => `
        <div class="pe-stage ${s.id === selectedId ? 'sel' : ''}" data-id="${esc(s.id)}">
          <span class="pe-no">${i + 1}</span>
          <div class="pe-stage-main">
            <input class="pe-input pe-stage-name" value="${esc(s.name)}" maxlength="24" placeholder="阶段名称" />
            <div class="pe-stage-meta">${s.topics.length} 个知识点 · ${stageHours(s)} 小时 · ${s.weeks} 周 ${stageStatusChip(s.status)}</div>
          </div>
          <div class="pe-ops">
            <button class="pe-icon" data-act="up" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button class="pe-icon" data-act="down" title="下移" ${i === draft.length - 1 ? 'disabled' : ''}>↓</button>
            <button class="pe-icon danger" data-act="del" title="删除阶段" ${draft.length <= 1 ? 'disabled' : ''}>✕</button>
          </div>
        </div>
        <div class="pe-stage-add"><button class="btn btn-ghost btn-sm" data-act="addstage" data-after="${esc(s.id)}">＋ 在此后加阶段</button></div>`
        )
        .join('')}`;
  }

  stagesBox.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (btn?.dataset.act === 'addstage') {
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
    const act = btn?.dataset.act;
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
    if (id !== selectedId && !e.target.closest('input')) {
      selectedId = id;
      suggestPanel = null;
      rerender();
    }
  });
  stagesBox.addEventListener('input', (e) => {
    const inp = e.target.closest('.pe-stage-name');
    if (!inp) return;
    const st = draft.find((s) => s.id === inp.closest('.pe-stage').dataset.id);
    st.name = inp.value;
    updateBar();
  });

  /* ---- 右栏：选中阶段的目标 / 周期 + 知识点表格 ---- */
  function renderTopics() {
    const s = sel();
    const others = draft.filter((x) => x.id !== s.id);
    topicsBox.innerHTML = `
      <div class="pe-topic-head">
        <div class="pe-topic-title"><h3>📘 第 ${draft.indexOf(s) + 1} 阶段的知识点</h3>${stageStatusChip(s.status)}</div>
        <div class="pe-field pe-weeks">
          <label>周期</label>
          <div class="weeks-stepper"><button class="wk-btn" data-wk="-1" ${s.weeks <= 1 ? 'disabled' : ''}>−</button><span class="wk-n">${s.weeks} 周</span><button class="wk-btn" data-wk="1" ${s.weeks >= 8 ? 'disabled' : ''}>＋</button></div>
          <span class="pe-hint">改周期会自动重排日程</span>
        </div>
        <div class="pe-field" style="grid-column:1 / -1;"><label>阶段目标</label><textarea class="pe-input pe-goal" maxlength="120" rows="2" placeholder="这个阶段要学会什么（可不填）">${esc(s.goal)}</textarea></div>
      </div>
      <div class="pe-table">
        ${s.topics
          .map(
            (t, i) => `
          <div class="pe-topic" data-id="${esc(t.id)}">
            <div class="pe-row">
              <div class="pe-ops">
                <button class="pe-icon" data-act="up" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button class="pe-icon" data-act="down" title="下移" ${i === s.topics.length - 1 ? 'disabled' : ''}>↓</button>
              </div>
              <input class="pe-input pe-t-name" value="${esc(t.name)}" maxlength="40" placeholder="知识点名称" />
              <div class="pe-hours" title="建议学时">
                <button class="pe-icon" data-act="h-" ${t.hours <= 1 ? 'disabled' : ''}>−</button><span>${t.hours}h</span><button class="pe-icon" data-act="h+" ${t.hours >= 40 ? 'disabled' : ''}>＋</button>
              </div>
              ${
                others.length
                  ? `<select class="pe-input pe-move" title="移动到其他阶段"><option value="">移动到…</option>${others.map((o) => `<option value="${esc(o.id)}">→ ${esc(o.name)}</option>`).join('')}</select>`
                  : ''
              }
              <span class="pe-mastery mc-${masteryLevel(t.mastery)}" title="当前掌握度">${t.mastery}%</span>
              <button class="pe-icon danger" data-act="del" title="删除知识点" ${s.topics.length <= 1 ? 'disabled' : ''}>✕</button>
            </div>
            <input class="pe-input pe-t-why" value="${esc(t.why)}" maxlength="80" placeholder="为什么学它（可不填）" />
          </div>`
          )
          .join('')}
        <div class="pe-topic pe-new">
          <div class="pe-row">
            <span class="pe-ops pe-plus">＋</span>
            <input class="pe-input pe-new-name" maxlength="40" placeholder="新知识点名称，回车添加" />
            <input class="pe-input pe-new-hours" type="number" min="1" max="40" value="2" title="建议学时" />
            <button class="btn btn-outline btn-sm pe-new-add">添加</button>
          </div>
        </div>
      </div>
      <div class="pe-suggest">
        <button class="btn btn-ghost btn-sm" id="pe-suggest">✦ 让看山推荐知识点</button>
        <span class="pe-hint">看山会结合阶段目标和已有知识点给几个候选，勾选后加入草稿</span>
      </div>
      <div id="pe-suggest-panel"></div>`;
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
    rerender();
    topicsBox.querySelector('.pe-new-name')?.focus();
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
    const wk = e.target.closest('[data-wk]');
    if (wk) {
      s.weeks = Math.max(1, Math.min(8, Number(s.weeks) + Number(wk.dataset.wk)));
      rerender();
      return;
    }
    const topicEl = e.target.closest('.pe-topic:not(.pe-new)');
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
    } else if (act === 'del') {
      if (s.topics.length <= 1) return;
      const t = s.topics[i];
      if (!window.confirm(`确定删除知识点「${t.name}」吗？（保存后生效）`)) return;
      s.topics.splice(i, 1);
      rerender();
    }
  });
  topicsBox.addEventListener('change', (e) => {
    const mv = e.target.closest('.pe-move');
    if (!mv || !mv.value) return;
    const s = sel();
    const to = draft.find((x) => x.id === mv.value);
    const i = s.topics.findIndex((t) => t.id === mv.closest('.pe-topic').dataset.id);
    if (!to || i < 0) return;
    if (s.topics.length <= 1) {
      toast(`「${s.name}」只剩这一个知识点，不能移走`, 'err');
      return;
    }
    const [t] = s.topics.splice(i, 1);
    to.topics.push(t);
    toast(`「${t.name}」已移到「${to.name}」（保存后生效）`, 'ok');
    rerender();
  });
  topicsBox.addEventListener('input', (e) => {
    const s = sel();
    if (e.target.classList.contains('pe-goal')) {
      s.goal = e.target.value;
      updateBar();
      return;
    }
    const topicEl = e.target.closest('.pe-topic:not(.pe-new)');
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
