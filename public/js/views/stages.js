// 阶段详情：原「阶段详情」tab 独立成页 + 规划调整面板合并 + 用户自主管理（增删知识点/周数/TodoList）
// 想按自己的想法改计划：顶部「编辑计划」进入可视化编辑器（#/plan/edit），或直接在答疑坊里跟看山说
import { api, streamApi } from '../api.js';
import {el, esc, toast, showOverlay, hideOverlay, masteryBar, stageStatusChip, avgMastery, fmtDate, multiline, kanshan, zhihuChipsHtml, stageResourcesHtml } from '../ui.js';
import { openTutor } from '../tutor.js';

export function renderStages(session, navigate, refresh) {
  const main = document.getElementById('main');
  if (!session?.plan) {
    navigate('#/home');
    return;
  }
  const { plan } = session;
  const stages = plan.stages;
  const allTopics = stages.flatMap((s) => s.topics);
  const overallMastery = allTopics.length ? Math.round(allTopics.reduce((s, t) => s + t.mastery, 0) / allTopics.length) : 0;
  const weeks = stages.reduce((s, st) => s + st.weeks, 0);
  const latestQuiz = [...session.quizzes].reverse().find((q) => q.status === 'graded');
  const gapPlans = Object.entries(session.notes).filter(([, n]) => n.gaps);
  const graded = session.quizzes.filter((q) => q.status === 'graded' && q.result);

  main.innerHTML = '';
  const page = el(`
    <div class="stack">
      <div class="page-head">
        <h1>📋 阶段详情 · ${esc(plan.title)}
          <span class="page-actions">
            <span class="chip chip-blue">${stages.length} 个阶段</span>
            <span class="chip chip-gray">约 ${weeks} 周</span>
            ${plan.adjustCount ? `<span class="chip chip-amber">已动态调整 ${plan.adjustCount} 次</span>` : ''}
            <a class="btn btn-primary" href="#/plan/edit" id="btn-plan-edit">✏️ 编辑计划</a>
            <a class="btn btn-outline btn-sm" href="#/plan">🗺️ 查看路径总览</a>
          </span>
        </h1>
        <p class="page-sub">在这里查看与整理每个阶段。想按自己的想法调整知识点或阶段（改名、改学时、增删、排序、移动），点「✏️ 编辑计划」进入可视化编辑；也可以直接跟看山说想怎么改。卡片里还能勾选 TodoList、快捷增删知识点、调整周期，或让 AI 基于测验与缺口动态调整。</p>
      </div>

      <div class="card">
        <h3>⚙️ 规划调整（AI 动态调整 + 自主管理）</h3>
        <div class="info-list">
          ${
            graded.length
              ? graded
                  .slice(-3)
                  .map((q) => {
                    const st = stages.find((s) => s.id === q.stageId);
                    return `<div class="info-row"><span class="info-label">阶段测验</span><span>${esc(st?.name || '')}：${esc(q.result.overall.summary.slice(0, 40))}</span><span class="chip ${q.result.overall.score >= 60 ? 'chip-green' : 'chip-red'}">${q.result.overall.score} 分</span></div>`;
                  })
                  .join('')
              : '<div class="info-row"><span class="info-label">阶段测验</span><span style="color:var(--ink-3);font-size:12.5px;">暂无测验结果——完成一次阶段测验后，调整会更有针对性。</span></div>'
          }
          ${
            gapPlans.length
              ? `<div class="info-row"><span class="info-label">缺口检测</span><span>${esc(gapPlans.map(([, n]) => n.gaps.summary).filter(Boolean).join('；').slice(0, 80) || '有记录')}</span></div>`
              : ''
          }
          ${
            (session.experiences || []).length
              ? `<div class="info-row"><span class="info-label">历史经验</span><span>${session.experiences.length} 条会自动作为调整参考</span></div>`
              : ''
          }
          ${plan.lastAdjust ? `<div class="info-row"><span class="info-label">上次调整</span><span>（${fmtDate(plan.lastAdjust.at)}）${esc(plan.lastAdjust.summary)}</span></div>` : ''}
        </div>
        <div class="toolbar">
          <button class="btn btn-primary btn-lg" id="btn-adjust" ${graded.length || gapPlans.length ? '' : 'disabled'}>🐾 看山开始调整（实时展示思路）</button>
          <button class="btn" id="btn-tutor-edit" title="打开答疑坊，直接告诉看山你想怎么改计划">💬 跟看山说想怎么改</button>
          <span style="color:var(--ink-3);font-size:12px;">看山会先和你商量好改法，再给出方案，你确认后才生效</span>
        </div>
        <div id="adjust-stream-slot"></div>
      </div>

      <div id="stage-cards" class="stack"></div>
    </div>`);

  renderStageCards();

  function renderStageCards() {
    const host = page.querySelector('#stage-cards');
    host.innerHTML = '';
    stages.forEach((stage, i) => {
      const quizDone = ['tested', 'reviewed'].includes(stage.status);
      const card = el(`
        <div class="stage-card">
          <div class="stage-head">
            <div class="idx">${i + 1}</div>
            <div>
              <h4>${esc(stage.name)} ${stageStatusChip(stage.status)}</h4>
              <div class="meta">${stage.start ? `${fmtDate(stage.start)} ~ ${fmtDate(stage.end)} · ` : ''}平均掌握度 ${avgMastery(stage)}%</div>
            </div>
            <div class="stage-actions">
              <div class="weeks-stepper" title="调整本阶段周期（周）">
                <button class="wk-btn" data-d="-1">−</button>
                <span class="wk-n">${stage.weeks} 周</span>
                <button class="wk-btn" data-d="1">＋</button>
              </div>
              <a class="btn btn-primary btn-sm" href="#/plan/edit/${stage.id}" title="在编辑器里调整这个阶段的知识点">✏️ 编辑本阶段</a>
              <a class="btn btn-ghost btn-sm" href="#/learn/${stage.id}">📖 进入学习</a>
              <a class="btn btn-outline btn-sm" href="#/quiz/${stage.id}">✏️ ${quizDone ? '再测一次' : '阶段测验'}</a>
              <a class="btn btn-outline btn-sm ${stage.status === 'tested' || stage.status === 'reviewed' ? '' : 'is-disabled'}" href="#/review/${stage.id}">🔁 去复盘</a>
            </div>
          </div>
          ${stage.goal ? `<div class="stage-goal">🎯 ${esc(stage.goal)}</div>` : ''}
          ${stage.topics
            .map(
              (t) => `
            <div class="topic-manage">
              <div class="topic-row">
                <span class="topic-name">${esc(t.name)}</span>
                ${t.why ? `<span class="topic-why">${esc(t.why)}</span>` : ''}
                <span class="topic-hours">${t.hours}h</span>
                ${masteryBar(t)}
                <button class="topic-x" data-topic="${esc(t.id)}" title="移除该知识点">✕</button>
              </div>
              <div class="todo-list">
                ${(t.todos || [])
                  .map(
                    (td, ti) => `
                  <label class="todo-row">
                    <input type="checkbox" data-topic="${esc(t.id)}" data-ti="${ti}" ${td && typeof td === 'object' && td.done ? 'checked' : ''} />
                    <span>${esc(typeof td === 'object' ? td.text : td)}</span>
                  </label>`
                  )
                  .join('')}
                <div class="todo-add">
                  <input type="text" class="todo-new" data-topic="${esc(t.id)}" placeholder="补充一个操作级任务…" maxlength="40" />
                </div>
              </div>
            </div>`
            )
            .join('')}
          <details class="topic-add">
            <summary>➕ 添加知识点</summary>
            <div class="topic-add-form">
              <input type="text" class="ta-name" placeholder="知识点名称（如：格式刷的连续刷技巧）" maxlength="40" />
              <input type="number" class="ta-hours" min="1" max="40" value="2" title="建议学时" />
              <button class="btn btn-outline btn-sm ta-save">添加到本阶段</button>
            </div>
          </details>
          ${stage.milestone ? `<div class="stage-milestone">🏁 里程碑：${esc(stage.milestone)}</div>` : ''}
          ${stageResourcesHtml(stage.resources)}
          ${zhihuChipsHtml(stage.zhihu)}
        </div>`);
      host.appendChild(card);
    });

    // 周数步进
    host.querySelectorAll('.wk-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const stageId = btn.closest('.stage-card').__stageId;
        const st = stages.find((s) => s.id === stageId);
        const d = Number(btn.dataset.d);
        try {
          await api.manualEdit({ stageId: st.id, action: 'set_weeks', weeks: st.weeks + d });
          toast('周期已调整，日程已重排', 'ok');
          await refresh();
          renderStageCards();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });

    // 移除知识点
    host.querySelectorAll('.topic-x').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('确定移除这个知识点吗？其掌握度记录将一并移除。')) return;
        try {
          await api.manualEdit({ stageId: btn.closest('.stage-card').__stageId, action: 'remove_topic', topicId: btn.dataset.topic });
          toast('知识点已移除', 'ok');
          await refresh();
          renderStageCards();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });

    // TodoList 勾选
    host.querySelectorAll('.todo-row input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        try {
          await api.manualEdit({
            stageId: cb.closest('.stage-card').__stageId,
            action: 'toggle_todo',
            topicId: cb.dataset.topic,
            todoIndex: Number(cb.dataset.ti)
          });
        } catch {
          cb.checked = !cb.checked;
          toast('状态更新失败', 'err');
        }
      });
    });

    // 新增任务
    host.querySelectorAll('.todo-new').forEach((inp) => {
      inp.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter') return;
        const text = inp.value.trim();
        if (!text) return;
        try {
          await api.manualEdit({ stageId: inp.closest('.stage-card').__stageId, action: 'add_todo', topicId: inp.dataset.topic, text });
          inp.value = '';
          toast('任务已添加', 'ok');
          await refresh();
          renderStageCards();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });

    // 添加知识点
    host.querySelectorAll('.topic-add .ta-save').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const form = btn.closest('.topic-add-form');
        const name = form.querySelector('.ta-name').value.trim();
        if (!name) {
          toast('请填写知识点名称', 'err');
          return;
        }
        try {
          await api.manualEdit({ stageId: btn.closest('.stage-card').__stageId, action: 'add_topic', name, hours: Number(form.querySelector('.ta-hours').value) || 2 });
          toast('知识点已添加', 'ok');
          await refresh();
          renderStageCards();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });

    // 卡片关联 stageId（供事件处理取用）
    [...host.querySelectorAll('.stage-card')].forEach((cardEl, i) => {
      cardEl.__stageId = stages[i].id;
    });
  }

  // 跟看山说想怎么改：打开答疑坊（看山会先聊清楚改法，再给方案卡片，确认后生效）
  page.querySelector('#btn-tutor-edit').addEventListener('click', () => openTutor());

  // AI 动态调整（自 adjust 页迁入，流式展示思路）
  page.querySelector('#btn-adjust').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const slot = page.querySelector('#adjust-stream-slot');
    slot.innerHTML = `
      <div class="card stream-panel" style="margin-top:14px;">
        <h3>🐾 看山的调整思路 <span class="typing-inline">实时生成中<span class="stream-cursor"></span></span></h3>
        <div class="stream-text-body" id="adjust-narration"></div>
        <div id="adjust-result" style="margin-top:10px;"></div>
      </div>`;
    slot.scrollIntoView({ behavior: 'smooth' });
    const narration = slot.querySelector('#adjust-narration');

    try {
      await streamApi('/plan/adjust/stream', {}, (ev) => {
        if (ev.type === 'delta') {
          narration.textContent = ev.text;
        } else if (ev.type === 'done') {
          slot.querySelector('h3').innerHTML = '✅ 看山调整完成';
          const resultBox = slot.querySelector('#adjust-result');
          resultBox.innerHTML = `
            <div class="stage-milestone">📋 ${esc(ev.summary)}</div>
            ${ev.applied?.length ? `<ul style="margin:8px 0 0 18px;color:var(--ink-2);font-size:13px;">${ev.applied.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : '<p style="color:var(--ink-3);font-size:12.5px;margin-top:8px;">本次无需改动路径结构。</p>'}
            ${ev.reminders?.length ? `<div class="reminder-banner" style="margin-top:10px;"><h4>🔔 主动提醒</h4><ul>${ev.reminders.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : ''}
            <div style="margin-top:12px;"><a class="btn btn-primary btn-sm" href="#/plan">查看调整后的路径 →</a></div>`;
          toast('路径已动态调整', 'ok');
          refresh().catch(() => {});
        } else if (ev.type === 'error') {
          slot.querySelector('h3').innerHTML = '❌ 看山走神了，重试一下？';
          narration.insertAdjacentHTML('beforeend', `<p style="color:var(--red);font-size:13px;">${esc(ev.message)}</p>`);
          btn.disabled = false;
        }
      });
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
    }
  });

  main.appendChild(page);
}
