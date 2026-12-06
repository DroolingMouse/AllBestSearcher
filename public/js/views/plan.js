// 学习路径总览：鱼骨图 / 掌握度热力图 / 甘特图 / 阶段详情 + 动态调整
import { api } from '../api.js';
import { el, esc, toast, showOverlay, hideOverlay, masteryBar, stageStatusChip, avgMastery, fmtDate, multiline, kanshan, zhihuChipsHtml } from '../ui.js';
import { renderFishbone, renderHeatmap, renderGantt } from '../charts.js';

export function renderPlan(session, navigate, refresh) {
  const main = document.getElementById('main');
  if (!session?.plan) {
    navigate('#/home');
    return;
  }
  const { plan } = session;
  const stages = plan.stages;
  const allTopics = stages.flatMap((s) => s.topics);
  const overallMastery = allTopics.length
    ? Math.round(allTopics.reduce((s, t) => s + t.mastery, 0) / allTopics.length)
    : 0;
  const testedStages = stages.filter((s) => ['tested', 'reviewed'].includes(s.status)).length;
  const reviewedStages = stages.filter((s) => s.status === 'reviewed').length;
  const weeks = stages.reduce((s, st) => s + st.weeks, 0);
  const latestQuiz = [...session.quizzes].reverse().find((q) => q.status === 'graded');

  main.innerHTML = '';
  const page = el(`
    <div>
      <div class="page-head">
        <h1>🎯 ${esc(plan.title)}
          <span class="page-actions">
            <a class="btn btn-outline btn-sm" href="#/stages">📋 阶段详情</a>
            <span class="chip chip-blue">${stages.length} 个阶段</span>
            <span class="chip chip-gray">约 ${weeks} 周</span>
            ${plan.adjustCount ? '<span class="chip chip-amber">已动态调整 ' + plan.adjustCount + ' 次</span>' : ''}
          </span>
        </h1>
        <p class="page-sub">${esc(plan.summary)}</p>
      </div>

      <div class="stats-row">
        <div class="stat-card"><div class="num">${overallMastery}<small>%</small></div><div class="label">平均掌握度</div></div>
        <div class="stat-card"><div class="num">${allTopics.reduce((s, t) => s + t.hours, 0)}<small>h</small></div><div class="label">总学时</div></div>
        <div class="stat-card"><div class="num">${testedStages}<small>/${stages.length}</small></div><div class="label">已测验阶段</div></div>
        <div class="stat-card"><div class="num">${reviewedStages}<small>/${stages.length}</small></div><div class="label">已复盘阶段</div></div>
      </div>

      ${plan.advice || session.experiences?.length
        ? `<div class="grid-2">
             ${plan.advice ? '<div class="card"><h3>💡 看山的学习建议</h3><p style="color:var(--ink-2);font-size:13px;">' + multiline(plan.advice) + '</p></div>' : ''}
             <div id="reminder-slot" class="card"></div>
           </div>`
        : ''}
      ${stages.every((s) => s.status === 'reviewed') && plan.adjustCount > 0
        ? `<div class="card kanshan-loop-done" style="margin-top:16px;"><div class="kanshan-loop-gif">${kanshan('ball', 96)}</div>
           <div><b>🎉 看山运球庆祝：整条路径闭环完成！</b>
           <div style="color:var(--ink-2);font-size:12.5px;margin-top:2px;">五个环节全部走通，这条路径从规划到复盘都被你跑了一遍。可以开始下一条计划了。</div></div></div>`
        : ''}

      <div class="tabs" id="chart-tabs" style="margin-top:16px;">
        <button class="tab active" data-tab="fish">🦴 鱼骨图</button>
        <button class="tab" data-tab="heat">🔥 掌握度热力图</button>
        <button class="tab" data-tab="gantt">📅 甘特图</button>
      </div>
      <div class="card">
        <div id="tab-fish" class="chart-wrap" role="region" aria-label="学习路径鱼骨图，可横向滚动" tabindex="0"></div>
        <div id="tab-heat" class="chart-wrap" style="display:none;"></div>
        <div id="tab-gantt" class="chart-wrap" style="display:none;"></div>
      </div>
      <details class="card chart-data">
        <summary>查看阶段和知识点列表</summary>
        <ol>
          ${stages.map((s) => `<li><a href="#/learn/${esc(s.id)}">${esc(s.name)}</a> · ${s.weeks} 周
            ${s.topics.length ? `<ul>${s.topics.map((t) => `<li>${esc(t.name)} · 掌握度 ${t.mastery}%</li>`).join('')}</ul>` : ''}
          </li>`).join('')}
        </ol>
      </details>

    </div>`);

  // 经验提醒（主动提醒：来自经验库）—— 渲染进建议旁的栅格单元
  if (session.experiences?.length) {
    const host = page.querySelector('#reminder-slot');
    if (host) {
      host.classList.add('reminder-banner');
      host.style.marginBottom = '0';
      host.innerHTML = `
        <h4>🔔 基于你的历史经验的主动提醒（${session.experiences.length} 条经验已沉淀，规划与出题时会自动参考）</h4>
        <ul>
          ${session.experiences.slice(-3).map((e) => `<li>[${e.type === 'error' ? '⚠️ 错误经验' : '✅ 正面经验'}] ${esc(e.title)} —— ${esc(e.detail)}（${esc(e.source)}）</li>`).join('')}
        </ul>`;
    }
  }

  // Tab 切换
  const tabs = page.querySelectorAll('#chart-tabs .tab');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      ['fish', 'heat', 'gantt'].forEach((k) => {
        page.querySelector(`#tab-${k}`).style.display = k === tab.dataset.tab ? '' : 'none';
      });
      renderActive(tab.dataset.tab);
    });
  });

  function renderActive(key) {
    const map = { fish: renderFishbone, heat: renderHeatmap, gantt: renderGantt };
    if (map[key]) {
      map[key](page.querySelector(`#tab-${key}`), plan);
    }
  }
  renderActive('fish');

  main.appendChild(page);
}
