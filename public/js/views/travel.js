// 毕业旅行攻略（学习地图的收官激励）：沙盘上开过的火车，现在可以开到现实里。
// 全部阶段复盘完成后，看山把用户「云游」过的省份路线写成一份真实可出发的旅行攻略（服务端 /api/plan/travel），
// 每一站对应一个学习阶段；可导出 Markdown、打印 / 存 PDF、复制全文。本文件只负责界面与导出。
import { el, esc, toast } from '../ui.js';

const STOP_ICON = { 景点: '🏞️', 美食: '🍜', 体验: '🎡', 住宿: '🏠' };

export function isTravelUnlocked(plan, route) {
  if (!plan.stages.length || !route?.stations?.length || route.needsRefresh) return false;
  const stationIds = new Set(route.stations.map((station) => station.stageId));
  return plan.stages.every((stage) => stage.status === 'reviewed' && stationIds.has(stage.id));
}

/* ---- 沙盘下方的攻略卡片：已就绪 / 毕业礼物（100%）/ 预告（未完成） ---- */

export function renderTravelCard(box, { plan, route, onGenerate }) {
  if (!box) return;
  if (!route?.stations?.length) {
    box.innerHTML = '';
    return;
  }
  const n = plan.stages.length;
  const done = isTravelUnlocked(plan, route);
  const places = route.stations.map((st) => st.place).join(' → ');
  // 路线换了省份后，旧攻略不再匹配，视为过期（服务端下次生成会覆盖）
  const travel = plan.travel?.province === route.province ? plan.travel : null;
  const bind = (act, fn) => {
    const btn = box.querySelector(`[data-act="${act}"]`);
    if (btn) btn.addEventListener('click', fn);
  };
  const open = () => openTravelModal({ plan, route, onGenerate });

  if (travel?.days?.length) {
    // 阶段改名 / 增删后攻略与路线对不上：标记为过期，主按钮改为重新写
    const stale = Boolean(plan.travel.stale);
    box.innerHTML = `
      <div class="travel-card travel-ready">
        <div class="travel-card-main">
          <b>${done ? '🎓 毕业旅行攻略已就绪' : '🗺️ 毕业旅行攻略预览'}${stale ? '（阶段已修改，内容可能对不上）' : ''}</b>
          <span>${esc(travel.title)} · ${travel.days.length} 天 · 云游${esc(route.province)}${stale ? ' · 建议按新的阶段重新写一份' : ''}</span>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap;">
          <button class="btn ${stale ? 'btn-ghost' : 'btn-primary'}" data-act="open">📖 查看攻略</button>
          <button class="btn ${stale ? 'btn-primary' : ''}" data-act="regen">🔄 重新写一份</button>
        </div>
      </div>`;
    bind('open', open);
    bind('regen', onGenerate);
    return;
  }
  if (done) {
    box.innerHTML = `
      <div class="travel-card travel-reward">
        <h3>🎁 毕业快乐！学习路线已全部完成</h3>
        <p>「${esc(plan.title)}」的全部 ${n} 个阶段都复盘完成，沙盘长满了。看山准备了一份毕业礼物：把你在沙盘上云游过的这条路线——${esc(places)}——变成一条真的可以出发的旅行路线。每一站都对应你走过的一个学习阶段，学过的东西，去现场再看一遍。</p>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px;">
          <button class="btn btn-primary" data-act="gen">🗺️ 让看山写毕业旅行攻略</button>
          <span class="travel-hint">看山会先翻知乎上各站的攻略和高赞经验，再动笔 · 约 1 分钟</span>
        </div>
      </div>`;
    bind('gen', onGenerate);
    return;
  }
  box.innerHTML = `
    <div class="travel-card travel-teaser">
      <span>🎁 <b>毕业礼物预告</b>：${route.needsRefresh ? '请先重新生成路线。' : ''}把全部 ${n} 个阶段的复盘都完成后，看山会把你云游过的这条路线写成一份真实可出发的旅行攻略，作为毕业礼物。</span>
      <button class="btn btn-ghost btn-sm" data-act="gen">先看看它会长什么样 →</button>
    </div>`;
  bind('gen', onGenerate);
}

// 生成中的进度卡：分步点亮 + 计时；返回停止函数
export function travelProgress(box, route, unlocked) {
  const steps = [
    '翻遍知乎上关于各站的攻略和高赞经验',
    '挑出值得去的景点、必吃的美食和实用提示',
    '把每一站和你走过的学习阶段串起来',
    '写成一份可以直接出发的行程'
  ];
  const places = route.stations.map((st) => st.place).join(' → ');
  box.innerHTML = `
    <div class="travel-card travel-busy">
      <h3>🗺️ 看山正在写${unlocked ? '你的毕业旅行攻略' : '毕业旅行攻略预览'}</h3>
      <p class="travel-route">${esc(places)}</p>
      <ol class="travel-steps">${steps.map((s, i) => `<li data-step="${i}" class="done">${s}</li>`).join('')}</ol>
      <p class="travel-note">约 30~60 秒，看山写得比较认真…（已用 <b class="travel-elapsed">0</b> 秒）</p>
    </div>`;
  const t0 = Date.now();
  const elapsed = box.querySelector('.travel-elapsed');
  const items = [...box.querySelectorAll('.travel-steps li')];
  let step = 0;
  const timer = setInterval(() => { elapsed.textContent = String(Math.round((Date.now() - t0) / 1000)); }, 500);
  // 每 9 秒点亮下一步，最后一步留到真正完成
  const stepper = setInterval(() => {
    step = Math.min(step + 1, steps.length - 2);
    items.forEach((li, i) => li.classList.toggle('done', i <= step));
  }, 9000);
  return () => {
    clearInterval(timer);
    clearInterval(stepper);
  };
}

/* ---- 攻略弹窗 ---- */

export function openTravelModal({ plan, route, onGenerate }) {
  const travel = plan.travel?.province === route.province ? plan.travel : null;
  if (!travel?.days?.length) return;
  const preview = !isTravelUnlocked(plan, route);
  const places = route.stations.map((st) => st.place).join(' → ');
  const src = (idx) => travel.sources.find((s) => s.idx === idx);
  const date = travel.generatedAt ? travel.generatedAt.slice(0, 10) : '';

  const dayCard = (d) => `
    <section class="travel-day">
      <header class="travel-day-head">
        <span class="travel-day-no">第 ${d.day} 天</span>
        <b>${esc(d.station)}</b>
        ${d.stage ? `<span class="chip chip-blue">学习回响 · ${esc(d.stage)}</span>` : ''}
      </header>
      ${d.slogan ? `<div class="travel-day-slogan">${esc(d.slogan)}</div>` : ''}
      <ol class="travel-stops">
        ${d.stops
          .map(
            (s) => `
          <li>
            <div class="travel-stop-name"><span class="travel-stop-type">${STOP_ICON[s.type] || '✨'} ${esc(s.type)}</span><b>${esc(s.name)}</b></div>
            <p>${esc(s.why)}</p>
            ${s.tip ? `<p class="travel-stop-tip">💡 ${esc(s.tip)}</p>` : ''}
            ${
              s.refs.length
                ? `<div class="travel-refs">${s.refs
                    .map((r) => (src(r) ? `<a href="${esc(src(r).url)}" target="_blank" rel="noopener noreferrer">知乎经验 #${r} ↗</a>` : ''))
                    .join('')}</div>`
                : ''
            }
          </li>`
          )
          .join('')}
      </ol>
      ${d.echo ? `<p class="travel-echo">🦊 看山的话：${esc(d.echo)}</p>` : ''}
    </section>`;

  const mask = el(`
    <div class="modal-mask">
      <div class="modal travel-modal">
        <div class="modal-head travel-modal-head">
          <div>
            <b>🗺️ 毕业旅行攻略 · 云游${esc(route.province)}</b>
            <div class="travel-modal-sub">${preview ? '先看看沿途有哪些值得探索的地方。' : '这条路线你已经在沙盘上开完了，现在，把它开到现实里。'}</div>
          </div>
          <button class="modal-close" title="关闭">✕</button>
        </div>
        <div class="travel-body">
          ${preview ? '<div class="chip chip-amber" style="margin-bottom:10px;">预览版 · 完成全部阶段复盘，并确保地图路线与当前计划一致，即可解锁</div>' : ''}
          <h2 class="travel-title">${esc(travel.title)}</h2>
          <p class="travel-lead">${esc(travel.lead)}</p>
          <div class="travel-meta">路线：${esc(places)} ｜ 对应学习计划：${esc(plan.title)}${date ? ` ｜ 看山整理于 ${date}` : ''}</div>
          <div class="row travel-actions">
            <button class="btn btn-primary" data-export="md">📄 导出 Markdown</button>
            <button class="btn" data-export="print">🖨 打印 / 存 PDF</button>
            <button class="btn" data-export="copy">📋 复制全文</button>
            ${onGenerate ? '<button class="btn btn-ghost" data-export="regen">🔄 重新写一份</button>' : ''}
          </div>
          ${travel.days.map(dayCard).join('')}
          ${
            travel.practical.length
              ? `<h3 class="travel-sec">🧳 行前必读</h3><ol class="travel-practical">${travel.practical.map((p) => `<li>${esc(p)}</li>`).join('')}</ol>`
              : ''
          }
          <h3 class="travel-sec">🎓 看山想对你说</h3>
          <p class="travel-closing">${esc(travel.closing)}</p>
          ${
            travel.sources.length
              ? `<h3 class="travel-sec">📚 参考的知乎经验（${travel.sources.length} 条）</h3>
                 <ol class="travel-sources">${travel.sources
                   .map(
                     (s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a><span>${esc(s.author || '知乎用户')}${s.votes ? ` · 赞同 ${s.votes}` : ''}</span></li>`
                   )
                   .join('')}</ol>`
              : ''
          }
          <p class="travel-note">攻略由看山基于知乎公开内容整理；景点信息、营业状态与交通请以官方为准。</p>
        </div>
      </div>
    </div>`);
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('.modal-close').addEventListener('click', close);
  mask.addEventListener('click', (e) => {
    if (e.target === mask) close();
  });
  mask.querySelectorAll('[data-export]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.export;
      if (act === 'regen') {
        close();
        onGenerate();
        return;
      }
      const md = travelToMarkdown(plan, route, travel);
      if (act === 'md') {
        downloadText(`${route.province}毕业旅行攻略.md`, md);
        toast('Markdown 已导出，可以放进任何笔记软件 📄', 'ok');
      } else if (act === 'print') {
        printTravel(plan, route, travel);
      } else if (act === 'copy') {
        try {
          await copyText(md);
          toast('攻略全文已复制 📋', 'ok');
        } catch (err) {
          toast('复制失败，请改用导出 Markdown', 'err');
        }
      }
    });
  });
}

/* ---- 导出 ---- */

export function travelToMarkdown(plan, route, travel) {
  const places = route.stations.map((st) => st.place).join(' → ');
  const src = (idx) => travel.sources.find((s) => s.idx === idx);
  const date = travel.generatedAt ? travel.generatedAt.slice(0, 10) : '';
  const lines = [];
  lines.push(`# ${travel.title}`, '', `> ${travel.lead}`, '', `路线：${places}`, `对应学习计划：${plan.title} · 由看山（刘看山）基于知乎公开内容整理${date ? ` · ${date}` : ''}`, '');
  for (const d of travel.days) {
    lines.push(`## 第 ${d.day} 天 · ${d.station}${d.slogan ? ` —— ${d.slogan}` : ''}`, '');
    if (d.echo) lines.push(`**学习回响**（${d.stage}）：${d.echo}`, '');
    for (const s of d.stops) {
      const first = s.refs.length ? src(s.refs[0]) : null;
      const cite = first ? `（[知乎经验：${first.title}](${first.url})${s.refs.length > 1 ? ` 等 ${s.refs.length} 条` : ''}）` : '';
      lines.push(`- **${s.type} · ${s.name}**：${s.why}${s.tip ? ` 💡 ${s.tip}` : ''}${cite}`);
    }
    lines.push('');
  }
  if (travel.practical.length) lines.push('## 🧳 行前必读', '', ...travel.practical.map((p) => `- ${p}`), '');
  lines.push('## 🎓 看山想对你说', '', travel.closing, '');
  if (travel.sources.length) {
    lines.push('## 📚 参考的知乎经验', '', ...travel.sources.map((s) => `${s.idx}. [${s.title}](${s.url})（${s.author || '知乎用户'}${s.votes ? ` · 赞同 ${s.votes}` : ''}）`), '');
  }
  lines.push('---', '攻略由看山基于知乎公开内容整理；景点信息、营业状态与交通请以官方为准。');
  return lines.join('\n');
}

function downloadText(filename, text) {
  const blob = new Blob(['\ufeff', text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0;';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('copy failed');
}

// 打印 / 存 PDF：在隐藏 iframe 里渲染一份精排页面再调用打印
function printTravel(plan, route, travel) {
  const src = (idx) => travel.sources.find((s) => s.idx === idx);
  const escHtml = esc;
  const places = route.stations.map((st) => st.place).join(' → ');
  const date = travel.generatedAt ? travel.generatedAt.slice(0, 10) : '';
  const body = travel.days
    .map(
      (d) => `
      <section class="day">
        <h2><span class="no">第 ${d.day} 天</span>${escHtml(d.station)}<small>${escHtml(d.stage || '')}</small></h2>
        ${d.slogan ? `<p class="slogan">${escHtml(d.slogan)}</p>` : ''}
        <ul>${d.stops
          .map(
            (s) => `<li><b>${STOP_ICON[s.type] || ''} ${escHtml(s.name)}</b><span class="type">${escHtml(s.type)}</span><p>${escHtml(s.why)}</p>${s.tip ? `<p class="tip">💡 ${escHtml(s.tip)}</p>` : ''}${s.refs.length ? `<p class="refs">知乎经验：${s.refs.map((r) => (src(r) ? `#${r} ${escHtml(src(r).title)}` : '')).join('；')}</p>` : ''}</li>`
          )
          .join('')}</ul>
        ${d.echo ? `<p class="echo">🦊 ${escHtml(d.echo)}</p>` : ''}
      </section>`
    )
    .join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>${escHtml(travel.title)}</title>
<style>
  body { margin: 0; padding: 36px 44px; background: #fbf3e6; color: #3b2a1e; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; line-height: 1.7; }
  h1 { margin: 0 0 6px; font-size: 26px; color: #8a4b2a; }
  .meta { color: #8a6a52; font-size: 12px; margin-bottom: 14px; }
  .lead { font-size: 14px; }
  .day { background: #fff; border-radius: 14px; padding: 16px 20px; margin: 18px 0; box-shadow: 0 2px 10px rgba(120, 80, 40, 0.08); break-inside: avoid; }
  .day h2 { margin: 0 0 6px; font-size: 18px; color: #8a4b2a; }
  .day h2 .no { display: inline-block; margin-right: 10px; padding: 1px 10px; border-radius: 999px; background: #e8933f; color: #fff; font-size: 12px; vertical-align: middle; }
  .day h2 small { margin-left: 10px; font-size: 12px; color: #5f97c8; font-weight: 500; }
  .slogan { margin: 0 0 8px; color: #8a6a52; font-style: italic; }
  ul { margin: 0; padding-left: 20px; }
  li { margin: 8px 0; }
  li p { margin: 2px 0 0; font-size: 13px; }
  .type { margin-left: 8px; font-size: 11px; color: #fff; background: #6bbf5a; padding: 0 8px; border-radius: 999px; vertical-align: middle; }
  .tip { color: #8a6a52; }
  .refs { color: #5f97c8; font-size: 12px; }
  .echo { margin: 10px 0 0; padding: 8px 12px; background: #f6ecdc; border-radius: 10px; font-size: 13px; }
  h3 { margin: 22px 0 6px; font-size: 16px; color: #8a4b2a; }
  ol.practical li, ol.sources li { font-size: 13px; margin: 4px 0; }
  .closing { font-size: 14px; padding: 12px 16px; background: #fff4dd; border-radius: 12px; }
  .sources a { color: #5f97c8; text-decoration: none; }
  .foot { margin-top: 24px; color: #a08a72; font-size: 11px; }
  @media print { body { background: #fff; padding: 12mm 14mm; } .day { box-shadow: none; border: 1px solid #eadbc6; } }
</style></head><body>
<h1>🗺️ ${escHtml(travel.title)}</h1>
<div class="meta">路线：${escHtml(places)} ｜ 对应学习计划：${escHtml(plan.title)} ｜ 看山（刘看山）基于知乎公开内容整理${date ? ` · ${date}` : ''}</div>
<p class="lead">${escHtml(travel.lead)}</p>
${body}
${travel.practical.length ? `<h3>🧳 行前必读</h3><ol class="practical">${travel.practical.map((p) => `<li>${escHtml(p)}</li>`).join('')}</ol>` : ''}
<h3>🎓 看山想对你说</h3>
<p class="closing">${escHtml(travel.closing)}</p>
${travel.sources.length ? `<h3>📚 参考的知乎经验</h3><ol class="sources">${travel.sources.map((s) => `<li><a href="${escHtml(s.url)}">${escHtml(s.title)}</a>（${escHtml(s.author || '知乎用户')}${s.votes ? ` · 赞同 ${s.votes}` : ''}）</li>`).join('')}</ol>` : ''}
<p class="foot">攻略由看山基于知乎公开内容整理；景点信息、营业状态与交通请以官方为准。</p>
</body></html>`;
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch (err) {
      toast('当前浏览器不支持直接打印，请改用导出 Markdown', 'err');
    }
    setTimeout(() => iframe.remove(), 60000);
  }, 400);
}
