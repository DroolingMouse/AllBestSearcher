// 三种路径可视化：鱼骨图（手绘 SVG）/ 掌握度热力图（ECharts）/ 甘特图（ECharts custom）
// 全部随深色模式切换配色
import { masteryColor, avgMastery, esc, chartPalette, isCoarse } from './ui.js';

const activeRenders = new Set();

function trackRender(container, fn) {
  activeRenders.add(fn);
  fn();
  // 每个容器只保留最新渲染函数
  for (const f of [...activeRenders]) {
    if (f.__container === container && f !== fn) activeRenders.delete(f);
  }
  fn.__container = container;
}

// 每个容器只保留最新渲染函数；主题切换/窗口变化时自动重渲染
export function mountChart(container, fn) {
  trackRender(container, fn);
}

window.addEventListener('resize', debounce(() => {
  for (const fn of [...activeRenders]) fn();
}, 300));

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// 主题切换时重渲染所有存活的图表
export function rerenderCharts() {
  for (const fn of [...activeRenders]) fn();
}

/* ================= 鱼骨图 ================= */

export function renderFishbone(container, plan) {
  trackRender(container, () => {
    const pal = chartPalette();
    const W = Math.max(880, container.clientWidth || 880);
    const stages = plan.stages;
    const n = stages.length;
    const headW = 170;
    const marginL = headW + 60;
    const marginR = 90;
    const maxLen = Math.min(
      220,
      Math.max(110, ...stages.map((s) => 70 + s.topics.length * 36))
    );
    const labelH = 86;
    const H = maxLen * 2 + labelH * 2 + 60;
    const cy = H / 2;
    const spineEnd = W - marginR;

    // 主骨上肋骨的挂点（均匀分布）
    const step = (spineEnd - marginL - 30) / n;
    const parts = [];
    parts.push(`<line x1="${headW + 6}" y1="${cy}" x2="${spineEnd}" y2="${cy}" stroke="${pal.spine}" stroke-width="4" stroke-linecap="round"/>`);
    // 尾部箭头
    parts.push(`<polygon points="${spineEnd},${cy - 9} ${spineEnd + 22},${cy} ${spineEnd},${cy + 9}" fill="${pal.spine}"/>`);

    // 鱼头（学习目标）
    const headH = 108;
    parts.push(`
      <foreignObject x="16" y="${cy - headH / 2}" width="${headW}" height="${headH}">
        <div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%;border-radius:18px;
          background:var(--head-grad);color:#fff;display:flex;flex-direction:column;
          align-items:center;justify-content:center;padding:10px 12px;box-shadow:0 6px 18px rgba(0,102,255,.35);">
          <div style="font-size:11px;opacity:.85;">🎯 学习目标</div>
          <div style="font-size:15px;font-weight:800;text-align:center;line-height:1.35;margin-top:4px;">${esc(plan.title)}</div>
        </div>
      </foreignObject>`);

    stages.forEach((stage, i) => {
      const dir = i % 2 === 0 ? -1 : 1; // -1 上 / 1 下
      const xi = marginL + 30 + step * (i + 0.5);
      const len = Math.min(maxLen - 20, 70 + stage.topics.length * 36);
      const ex = xi - Math.min(70, len * 0.42);
      const ey = cy + dir * len;
      const ribColor = masteryColor(avgMastery(stage));

      parts.push(`<line x1="${xi}" y1="${cy}" x2="${ex}" y2="${ey}" stroke="${pal.rib}" stroke-width="3" stroke-linecap="round"/>`);
      parts.push(`<circle cx="${xi}" cy="${cy}" r="5" fill="${ribColor}"/>`);

      // 知识点小刺（横向短线 + 名称 + 掌握度色点）
      const tn = stage.topics.length;
      stage.topics.forEach((t, j) => {
        const r = (j + 1) / (tn + 1);
        const px = xi + (ex - xi) * r;
        const py = cy + (ey - cy) * r;
        const short = t.name.length > 12 ? `${t.name.slice(0, 12)}…` : t.name;
        parts.push(`
          <g>
            <title>${esc(stage.name)} · ${esc(t.name)}（掌握度 ${t.mastery}%，${t.hours} 小时）</title>
            <line x1="${px}" y1="${py}" x2="${px - 16}" y2="${py}" stroke="${pal.twig}" stroke-width="2"/>
            <circle cx="${px - 22}" cy="${py}" r="4.5" fill="${masteryColor(t.mastery)}"/>
            <text x="${px - 30}" y="${py + 4.5}" text-anchor="end" font-size="12.5" fill="${pal.ink}">${esc(short)}</text>
          </g>`);
      });

      // 阶段标签（挂在肋骨外端）
      const boxW = 158;
      const boxH = 92; // 需容纳三行文字（全局行高下内容约 82px，74px 会裁掉标题顶部）
      const bx = Math.max(6, Math.min(W - boxW - 6, ex - boxW / 2 - 26));
      const by = dir === -1 ? ey - boxH - 12 : ey + 12;
      parts.push(`
        <foreignObject x="${bx}" y="${by}" width="${boxW}" height="${boxH}">
          <div xmlns="http://www.w3.org/1999/xhtml" title="${esc(stage.name)}" style="width:100%;height:100%;border-radius:12px;
            background:${pal.card};border:2px solid ${ribColor};box-shadow:0 3px 10px rgba(0,0,0,.15);overflow:hidden;
            padding:6px 12px;display:flex;flex-direction:column;justify-content:center;line-height:1.3;">
            <div style="font-size:12.5px;font-weight:800;color:${pal.ink};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(stage.name)}</div>
            <div style="font-size:11px;color:${pal.ink2};margin-top:4px;">${stage.weeks} 周 · ${stage.topics.length} 个知识点</div>
            <div style="font-size:11px;font-weight:700;color:${ribColor};margin-top:3px;">平均掌握度 ${avgMastery(stage)}%</div>
          </div>
        </foreignObject>`);
    });

    const svg = `
      <svg class="fishbone-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
        ${parts.join('\n')}
      </svg>
      <div class="legend-row">
        <span><span class="sw" style="background:#fa5151"></span>未掌握（&lt;30%）</span>
        <span><span class="sw" style="background:#ff9f1c"></span>起步（30~60%）</span>
        <span><span class="sw" style="background:#2fb26a"></span>基本掌握（60~85%）</span>
        <span><span class="sw" style="background:#00b578"></span>熟练（≥85%）</span>
        <span style="color:var(--ink-3)">${isCoarse() ? '长按知识点可查看详情' : '悬停知识点可查看详情'}</span>
      </div>`;
    container.style.height = 'auto';
    container.innerHTML = svg;
  });
}

/* ================= ECharts 通用主题选项（看板等视图复用） ================= */

export function baseAxis(extra = {}) {
  const pal = chartPalette();
  return {
    axisLabel: { color: pal.ink2, fontSize: 11, ...(extra.axisLabel || {}) },
    axisLine: { lineStyle: { color: pal.line }, ...(extra.axisLine || {}) },
    splitLine: { lineStyle: { color: pal.grid }, ...(extra.splitLine || {}) },
    axisTick: { lineStyle: { color: pal.line }, ...(extra.axisTick || {}) },
    nameTextStyle: { color: pal.ink2 }
  };
}

export function baseTooltip(extra = {}) {
  const pal = chartPalette();
  return {
    backgroundColor: pal.tooltipBg,
    borderColor: pal.line,
    textStyle: { color: pal.ink, fontSize: 12 },
    extraCssText: 'box-shadow: 0 4px 16px rgba(0,0,0,.18); border-radius: 8px;',
    ...extra
  };
}

export function ensureEChart(container) {
  return ensureChart(container);
}

/* ================= 掌握度热力图 ================= */

export function renderHeatmap(container, plan) {
  trackRender(container, () => {
    const pal = chartPalette();
    const stages = plan.stages;
    // 窄容器（手机）：压缩左侧阶段名占位、缩小字号，给绘图区留出可用宽度
    const narrow = (container.clientWidth || 0) < 480;
    const maxCols = Math.max(...stages.map((s) => s.topics.length));
    const data = [];
    stages.forEach((stage, row) => {
      stage.topics.forEach((t, col) => {
        data.push({
          value: [col, row, t.mastery],
          name: t.name,
          label: { color: t.mastery >= 60 ? '#ffffff' : pal.ink }
        });
      });
    });

    const chart = ensureChart(container);
    chart.resize();
    chart.setOption(
      {
        tooltip: baseTooltip({
          formatter: (p) => {
            const stage = stages[p.value[1]];
            const topic = stage.topics[p.value[0]];
            return `<b>${esc(topic.name)}</b><br/>阶段：${esc(stage.name)}<br/>掌握度：${topic.mastery}% · 建议 ${topic.hours} 小时`;
          }
        }),
        grid: { left: narrow ? 96 : 150, right: 40, top: 40, bottom: 60 },
        // 双向触控缩放（知识点 × 阶段）
        dataZoom: [
          { type: 'inside', xAxisIndex: 0, yAxisIndex: 0, zoomOnMouseWheel: true, moveOnMouseMove: true }
        ],
        xAxis: {
          type: 'category',
          position: 'top',
          data: Array.from({ length: maxCols }, (_, i) => `知识点${i + 1}`),
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: { color: pal.ink2, fontSize: 11 }
        },
        yAxis: {
          type: 'category',
          data: stages.map((s) => (s.name.length > (narrow ? 6 : 9) ? `${s.name.slice(0, narrow ? 6 : 9)}…` : s.name)),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: pal.line } },
          axisLabel: { color: pal.ink, fontWeight: 600, fontSize: narrow ? 10.5 : 12 }
        },
        visualMap: {
          min: 0,
          max: 100,
          calculable: true,
          orient: 'horizontal',
          left: 'center',
          bottom: 0,
          text: ['熟练', '未掌握'],
          inRange: { color: ['#f4b7b3', '#f6c667', '#8fd6a4', '#00a860'] },
          textStyle: { color: pal.ink2 }
        },
        series: [
          {
            type: 'heatmap',
            data,
            label: { show: true, formatter: (p) => `${p.value[2]}%`, fontSize: narrow ? 10 : 12, fontWeight: 700 },
            itemStyle: { borderColor: pal.card, borderWidth: 3, borderRadius: 6 },
            emphasis: { itemStyle: { shadowBlur: 8, shadowColor: 'rgba(0,0,0,0.25)' } }
          }
        ]
      },
      true
    );
  });
}

/* ================= 甘特图 ================= */

export function renderGantt(container, plan) {
  trackRender(container, () => {
    const pal = chartPalette();
    // 窄容器（手机）：压缩左右留白、加高 slider 便于手指拖动
    const narrow = (container.clientWidth || 0) < 480;
    const stages = [...plan.stages].sort((a, b) => (a.start < b.start ? -1 : 1));
    const day = 86400000;
    const startMs = Math.min(...stages.map((s) => +new Date(s.start)));
    const endMs = Math.max(...stages.map((s) => +new Date(s.end)));
    const data = stages.map((s) => ({
      name: s.name,
      value: [stages.indexOf(s), +new Date(s.start), +new Date(s.end) + day - 1, avgMastery(s)],
      stage: s
    }));

    const chart = ensureChart(container);
    chart.resize();
    chart.setOption(
      {
        tooltip: baseTooltip({
          formatter: (p) => {
            const s = p.data.stage;
            const topics = s.topics.map((t) => `${esc(t.name)}（${t.mastery}%）`).join('、');
            return `<b>${esc(s.name)}</b><br/>${s.start} ~ ${s.end}（${s.weeks} 周）<br/>平均掌握度 ${avgMastery(s)}%<br/><span style="font-size:11px;color:${pal.ink2}">知识点：${topics}</span>`;
          }
        }),
        grid: { left: narrow ? 96 : 150, right: narrow ? 30 : 60, top: 46, bottom: narrow ? 84 : 76 },
        // 触控/滚轮缩放时间轴（dataZoom）
        dataZoom: [
          { type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: true },
          { type: 'slider', xAxisIndex: 0, height: narrow ? 26 : 18, bottom: 10, fillerColor: 'rgba(0,102,255,0.14)', borderColor: pal.line, textStyle: { color: pal.ink3 } }
        ],
        xAxis: {
          type: 'time',
          min: startMs - day * 2,
          max: endMs + day * 2,
          ...baseAxis({ axisLabel: { formatter: (v) => echarts.time.format(v, '{M}-{d}', false), color: pal.ink2 } }),
          splitLine: { show: true, lineStyle: { color: pal.grid } }
        },
        yAxis: {
          type: 'category',
          data: stages.map((s) => (s.name.length > (narrow ? 6 : 9) ? `${s.name.slice(0, narrow ? 6 : 9)}…` : s.name)),
          inverse: true,
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: { color: pal.ink, fontWeight: 600, fontSize: narrow ? 10.5 : 12 }
        },
        series: [
          {
            type: 'custom',
            renderItem: (params, api) => {
              const idx = api.value(0);
              const start = api.coord([api.value(1), idx]);
              const end = api.coord([api.value(2), idx]);
              const h = api.size([0, 1])[1] * 0.48;
              const rect = {
                x: start[0],
                y: start[1] - h / 2,
                width: Math.max(end[0] - start[0], 4),
                height: h
              };
              const clipped = echarts.graphic.clipRectByRect(rect, {
                x: params.coordSys.x,
                y: params.coordSys.y,
                width: params.coordSys.width,
                height: params.coordSys.height
              });
              if (!clipped) return null;
              const color = masteryColor(api.value(3));
              return {
                type: 'rect',
                shape: { ...clipped, r: 7 },
                style: { fill: color, opacity: 0.9 },
                transition: ['shape']
              };
            },
            data,
            encode: { x: [1, 2], y: 0 },
            markLine: {
              symbol: 'none',
              lineStyle: { color: pal.primary, type: 'dashed', width: 1.5 },
              label: { formatter: '今天', color: pal.primary, fontSize: 11 },
              data: [{ xAxis: Date.now() }]
            }
          }
        ]
      },
      true
    );
  });
}

function ensureChart(container) {
  // 容器自带固定高度（如数据看板的 .echart 槽位）时，直接以容器为图表 DOM
  if (container.classList.contains('echart') || (container.style.height && !container.querySelector('.echart'))) {
    let selfInst = echarts.getInstanceByDom(container);
    if (!selfInst) selfInst = echarts.init(container);
    return selfInst;
  }
  let inner = container.querySelector('.echart');
  if (!inner) {
    inner = document.createElement('div');
    inner.className = 'echart';
    container.appendChild(inner);
  }
  const height = Math.max(320, Math.min(560, 160 + container.clientHeight));
  inner.style.height = `${height}px`;
  let inst = echarts.getInstanceByDom(inner);
  if (!inst) inst = echarts.init(inner);
  return inst;
}
