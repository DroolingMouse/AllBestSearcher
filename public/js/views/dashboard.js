// 数据看板：4 张数据卡 → 成绩走势（通栏）→ 掌握情况热力图（左）+ 甘特图（右）两列
import { el, esc, chartPalette, masteryColor, masteryLevel, dayKey, fmtDate, kanshan } from '../ui.js';
import { mountChart, baseTooltip, baseAxis, ensureEChart } from '../charts.js';
import { renderHeatmap, renderGantt } from '../charts.js';

export function renderDashboard(session, navigate) {
  const main = document.getElementById('main');

  if (!session?.plan) {
    main.innerHTML = `
      <div class="page-head">
        <h1>📊 数据看板</h1>
        <p class="page-sub">这里会用图表展示你的学习轨迹、掌握度变化与经验沉淀。</p>
      </div>
      <div class="card dash-empty">
        ${kanshan('sleep', 110)}
        <p>这里空空如也，看山打起了瞌睡。先<b>新建一个学习计划</b>把它叫醒。</p>
        <a class="btn btn-primary" href="#/home" style="margin-top:16px;">去新建计划 →</a>
      </div>`;
    return;
  }

  const { plan } = session;
  const topics = plan.stages.flatMap((s) => s.topics);
  const gradedQuizzes = session.quizzes.filter((q) => q.status === 'graded' && q.result);
  const testedCount = plan.stages.filter((s) => ['tested', 'reviewed'].includes(s.status)).length;
  const reviewedCount = plan.stages.filter((s) => s.status === 'reviewed').length;
  const avgAll = topics.length ? Math.round(topics.reduce((s, t) => s + t.mastery, 0) / topics.length) : 0;
  const totalH = topics.reduce((s, t) => s + t.hours, 0);

  main.innerHTML = '';
  const page = el(`
    <div>
      <div class="page-head">
        <h1>📊 数据看板
          <span class="page-actions">
            <span class="chip chip-blue">${esc(plan.title)}</span>
            ${plan.adjustCount ? `<span class="chip chip-amber">动态调整 ${plan.adjustCount} 次</span>` : ''}
          </span>
        </h1>
        <p class="page-sub">查看测验成绩、知识点掌握度与阶段日程。</p>
      </div>

      <div class="stats-row">
        <div class="stat-card"><div class="num">${totalH}<small>h</small></div><div class="label">计划总学时</div></div>
        <div class="stat-card"><div class="num">${avgAll}<small>%</small></div><div class="label">平均掌握度</div></div>
        <div class="stat-card"><div class="num">${testedCount}<small>/${plan.stages.length}</small></div><div class="label">已测验阶段</div></div>
        <div class="stat-card"><div class="num">${reviewedCount}<small>/${plan.stages.length}</small></div><div class="label">已复盘阶段</div></div>
      </div>

      <div class="dash-grid">
        <div class="dash-card span-2">
          <h3>📈 成绩走势 <span class="sub">每次测验得分 与 平均掌握度变化</span></h3>
          <div id="dash-line" class="echart"></div>
          ${gradedQuizzes.length ? `<details class="chart-data"><summary>查看历次测验得分</summary><ol>
            ${gradedQuizzes.map((q) => `<li>${esc(plan.stages.find((s) => s.id === q.stageId)?.name || '阶段测验')} · ${q.result.overall.score} 分</li>`).join('')}
          </ol></details>` : ''}
        </div>

        <div class="dash-card">
          <h3>🔥 掌握情况热力图 <span class="sub">知识点 × 阶段</span></h3>
          <div id="dash-heat"></div>
        </div>

        <div class="dash-card">
          <h3>📅 学习日程甘特图 <span class="sub">阶段推进</span></h3>
          <div id="dash-gantt"></div>
        </div>
      </div>
    </div>`);

  main.appendChild(page);

  /* ---- 成绩走势折线 ---- */
  mountChart(page.querySelector('#dash-line'), () => {
    const pal = chartPalette();
    const chart = ensureEChart(page.querySelector('#dash-line'));
    const hasQuiz = gradedQuizzes.length > 0;
    const scores = gradedQuizzes.map((q) => [q.result.gradedAt || q.startedAt, q.result.overall.score]);
    const mastery = gradedQuizzes.map((q) => {
      const stage = plan.stages.find((s) => s.id === q.stageId);
      return [q.result.gradedAt || q.startedAt, stage ? Math.round(stage.topics.reduce((x, t) => x + t.mastery, 0) / stage.topics.length) : avgAll];
    });

    chart.setOption(
      {
        tooltip: baseTooltip({ trigger: 'axis' }),
        legend: { textStyle: { color: pal.ink2 }, top: 0 },
        grid: { left: 50, right: 60, top: 36, bottom: 64 },
        dataZoom: [
          { type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: true, moveOnMouseMove: true },
          { type: 'slider', xAxisIndex: 0, height: 16, bottom: 8, fillerColor: 'rgba(0,102,255,0.14)', borderColor: pal.line, textStyle: { color: pal.ink3 } }
        ],
        xAxis: {
          type: 'time',
          ...baseAxis({ axisLabel: { formatter: (v) => echarts.time.format(v, '{M}-{d}', false), color: pal.ink2 } })
        },
        yAxis: { type: 'value', min: 0, max: 100, ...baseAxis(), axisLabel: { color: pal.ink2, formatter: '{value}%' } },
        series: hasQuiz
          ? [
              {
                name: '测验得分',
                type: 'line',
                data: scores,
                smooth: true,
                symbolSize: 8,
                itemStyle: { color: pal.series[0] },
                lineStyle: { width: 2.5 },
                areaStyle: { color: 'rgba(0,102,255,0.10)' }
              },
              {
                name: '阶段平均掌握度',
                type: 'line',
                data: mastery,
                smooth: true,
                symbolSize: 7,
                itemStyle: { color: pal.series[1] },
                lineStyle: { width: 2, type: 'dashed' }
              }
            ]
          : [{ type: 'line', data: [] }]
      },
      true
    );
    if (!hasQuiz) {
      chart.setOption({
        graphic: [
          {
            type: 'text',
            left: 'center',
            top: 'middle',
            style: { text: '还没有测验记录，完成一次阶段测验后这里会出现走势曲线', fill: pal.ink3, fontSize: 13 }
          }
        ]
      });
    }
  });

  /* ---- 掌握情况热力图（复用路径页热力图） ---- */
  mountChart(page.querySelector('#dash-heat'), () => renderHeatmap(page.querySelector('#dash-heat'), plan));

  /* ---- 学习日程甘特图（复用路径页甘特图） ---- */
  mountChart(page.querySelector('#dash-gantt'), () => renderGantt(page.querySelector('#dash-gantt'), plan));
}
