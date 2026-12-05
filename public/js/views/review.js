// 复盘页 + 经验库页
import { api } from '../api.js';
import { el, esc, toast, showOverlay, hideOverlay, multiline, kanshan, celebrate } from '../ui.js';

/* ---------- 复盘 ---------- */
export function renderReview(session, navigate, refresh, stageId) {
  const main = document.getElementById('main');
  const stage = session?.plan?.stages.find((s) => s.id === stageId);
  if (!stage) {
    navigate('#/stages');
    return;
  }
  const existing = [...session.reviews].reverse().find((r) => r.stageId === stage.id);
  const latestQuiz = [...(session.quizzes || [])]
    .reverse()
    .find((q) => q.stageId === stage.id && q.status === 'graded' && q.result);
  // 复盘之后又完成了新测验 → 旧复盘已过期：内容基于旧答卷，需要允许重新复盘
  const reviewOutdated = Boolean(
    existing &&
      latestQuiz &&
      new Date(latestQuiz.result?.gradedAt || latestQuiz.startedAt || 0) > new Date(existing.at || 0)
  );

  main.innerHTML = '';
  const page = el(`
    <div>
      <div class="page-head">
        <h1>🔁 阶段复盘 · ${esc(stage.name)}
          <span class="page-actions"><a class="btn btn-outline btn-sm" href="#/stages">← 返回路径</a></span>
        </h1>
        <p class="page-sub">AI 综合本阶段测验结果、笔记与知识缺口做复盘，沉淀「错误经验」与「正面经验」，后续规划会主动提醒。</p>
      </div>
      <div id="review-area"></div>
    </div>`);

  const area = page.querySelector('#review-area');

  // 答卷回放：按测验模式展示用户实际作答（出题式逐题/聊天对话/以答代考真题草稿）
  function renderAnswerReplay(quiz) {
    if (!quiz) return '';
    const modeName = quiz.mode === 'real' ? '以答代考 · 知乎真题' : quiz.mode === 'chat' ? '自然聊天式' : '看山出题式';
    let body = '';
    if (quiz.mode === 'questions') {
      body = (quiz.questions || [])
        .map((q) => {
          const ua = quiz.answers?.find((a) => String(a.qid) === String(q.id))?.answer || '（未作答）';
          return `
          <div class="replay-item">
            <div class="rq">${esc(q.question)}</div>
            <div class="ra">✍️ 你的作答：${esc(ua)}</div>
            ${q.reference ? `<div class="ref">📘 参考：${esc(q.reference)}</div>` : ''}
          </div>`;
        })
        .join('');
    } else if (quiz.mode === 'chat') {
      body = (quiz.chat || [])
        .map(
          (m) => `
        <div class="replay-item">
          <div class="rq">${m.role === 'assistant' ? '🦴 看山' : '🙂 你'}</div>
          <div class="ra">${esc(m.content)}</div>
        </div>`
        )
        .join('');
    } else if (quiz.mode === 'real') {
      body = `
        <div class="replay-item">
          <div class="rq">📌 真题：${esc(quiz.question?.title || '')}${quiz.question?.url ? ` <a href="${esc(quiz.question.url)}" target="_blank" rel="noopener noreferrer">查看原题 ↗</a>` : ''}</div>
          <div class="ra">✍️ 你的草稿：${esc(quiz.answer || '（未作答）')}</div>
        </div>`;
    }
    return `
      <details class="replay-box">
        <summary>📄 答卷回放 · ${esc(modeName)}${quiz.startedAt ? ` · ${esc((quiz.startedAt || '').slice(0, 10))}` : ''}</summary>
        <div>${body || '<div class="replay-item ra">（暂无作答记录）</div>'}</div>
      </details>`;
  }

  function renderReviewCard(review) {
    area.innerHTML = '';
    area.appendChild(
      el(`
      <div class="card">
        <div class="stack">
          ${
            reviewOutdated
              ? `
          <div class="reminder-banner">
            <h4>📌 这份复盘基于旧答卷</h4>
            <p style="color:var(--ink-2);font-size:12.5px;margin-top:6px;">你在这份复盘之后又完成了新的测验，下方经验总结可能已过时。</p>
            <button class="btn btn-primary btn-sm" id="btn-rereview" style="margin-top:10px;">🔄 基于最新答卷重新复盘</button>
          </div>`
              : ''
          }
          <p style="color:var(--ink-2);font-size:13.5px;">${multiline(review.summary)}</p>
          <div class="grid-2">
            <div>
              <h4 class="card-sec-title">📕 错误经验（已存入经验库）</h4>
              ${(review.errorLessons || [])
                .map(
                  (l) => `
                <div class="exp-item error">
                  <span class="icon">⚠️</span>
                  <div><b>${esc(l.title)}</b><div class="detail">${esc(l.detail)}</div></div>
                </div>`
                )
                .join('') || '<p style="color:var(--ink-3);font-size:12.5px;">本阶段没有值得沉淀的错误</p>'}
            </div>
            <div>
              <h4 class="card-sec-title">📗 正面经验（已存入经验库）</h4>
              ${(review.positiveLessons || [])
                .map(
                  (l) => `
                <div class="exp-item positive">
                  <span class="icon">✅</span>
                  <div><b>${esc(l.title)}</b><div class="detail">${esc(l.detail)}</div></div>
                </div>`
                )
                .join('') || '<p style="color:var(--ink-3);font-size:12.5px;">暂无</p>'}
            </div>
          </div>
          ${renderAnswerReplay(latestQuiz)}
          ${review.nextSuggestion ? `<div class="stage-milestone">🧭 下一步建议：${esc(review.nextSuggestion)}</div>` : ''}
          <div class="row">
            <a class="btn btn-primary" href="#/stages">← 返回路径，基于新掌握度调整规划</a>
          </div>
        </div>
      </div>`)
    );

    // 过期复盘：基于最新答卷重新跑一次复盘（重新复盘会替换本阶段上一轮写入的自动经验）
    area.querySelector('#btn-rereview')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      showOverlay('看山正在重新复盘…', '基于你最新一次的答卷提炼经验');
      try {
        await api.review(stage.id);
        hideOverlay();
        celebrate('看山按最新答卷重新复盘了一遍！');
        await refresh();
        toast('复盘已更新，本阶段旧经验条目已替换', 'ok');
        navigate('#/review/' + stage.id); // 同 hash 触发 route()，用最新数据重渲染
      } catch (err) {
        hideOverlay();
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });
  }

  if (existing) {
    renderReviewCard(existing);
  } else {
    area.appendChild(
      el(`
      <div class="card" style="text-align:center;padding:40px;">
        <p style="color:var(--ink-2);margin-bottom:16px;">本阶段尚未复盘。建议先完成阶段测验，复盘效果更好。</p>
        <button class="btn btn-primary btn-lg" id="btn-review">🐾 看山帮你复盘</button>
      </div>`)
    );
    area.querySelector('#btn-review').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      showOverlay('看山正在复盘…', '提炼错误经验与正面经验，写入经验库');
      try {
        const { review } = await api.review(stage.id);
        hideOverlay();
        renderReviewCard(review);
        celebrate('看山把这次的经验都记下来了！');
        await refresh();
        // 奖励紧跟行为（P1-5）：复盘完成的瞬间弹出 3 秒生长动画——不等用户自己想起去地图页
        playGrowthReward(session, stage, navigate);
        toast('复盘完成，经验已沉淀到经验库', 'ok');
      } catch (err) {
        hideOverlay();
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });
  }

  main.appendChild(page);
}

/* ---------- 复盘即播放（P1-5）：3 秒沙盘生长奖励动画 ----------
   旧设计「复盘后自己想起去地图页」导致生长动画不可达（打卡 0 / 攻略 0 的根因）。
   这里在复盘完成瞬间弹出进度条动画（旧 % → 新 %），并提供直达地图的重播入口。 */
function playGrowthReward(session, stage, navigate) {
  const route = session?.plan?.route;
  if (!route?.stations?.length) return;
  const stationProgress = (st) => {
    const s = session.plan.stages.find((x) => x.id === st.stageId);
    if (!s) return 0;
    if (s.status === 'reviewed') return 100;
    let cells = 0;
    if (s.status && s.status !== 'pending') cells += 1;
    if (String(session.notes?.[s.id]?.raw || '').trim()) cells += 1;
    if ((session.quizzes || []).some((q) => q.stageId === s.id && q.status === 'graded' && q.result)) cells += 1;
    return cells * 25;
  };
  const stations = route.stations;
  const pct = Math.round(stations.reduce((a, st) => a + stationProgress(st), 0) / stations.length);
  const mask = el(`
    <div class="modal-mask">
      <div class="modal" style="max-width:420px;text-align:center;">
        <div style="font-size:15px;font-weight:700;margin-top:4px;">🌱 沙盘又长大了一点</div>
        <div style="color:var(--ink-3);font-size:12.5px;margin-top:4px;">「${esc(stage.name)}」复盘完成，学习地图已同步生长</div>
        <div class="gr-bar" style="margin:18px auto 6px;max-width:300px;height:12px;border-radius:999px;background:var(--soft-bg);overflow:hidden;">
          <i class="gr-fill" style="display:block;height:100%;width:0;border-radius:999px;background:linear-gradient(90deg,#9ad66e,#3f9a4f);transition:width 3s cubic-bezier(.22,.9,.36,1);"></i>
        </div>
        <div class="gr-pct" style="font-size:24px;font-weight:700;color:#3f9a4f;font-variant-numeric:tabular-nums;">0%</div>
        <div style="display:flex;gap:8px;justify-content:center;margin-top:14px;">
          <button class="btn" id="gr-later">稍后再看</button>
          <button class="btn btn-primary" id="gr-map">🗺️ 去地图看生长回放</button>
        </div>
      </div>
    </div>`);
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('#gr-later').addEventListener('click', close);
  mask.querySelector('#gr-map').addEventListener('click', () => {
    close();
    location.hash = '#/assets/map'; // 地图页 buildScene 自带开场生长回放动画
  });
  // 下一帧起 3 秒过渡到目标百分比，数字与进度条同步走
  requestAnimationFrame(() => {
    mask.querySelector('.gr-fill').style.width = `${pct}%`;
    const t0 = performance.now();
    const tick = (t) => {
      const k = Math.min(1, (t - t0) / 3000);
      const eased = 1 - (1 - k) * (1 - k);
      mask.querySelector('.gr-pct').textContent = `${Math.round(pct * eased)}%`;
      if (k < 1 && mask.isConnected) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/* ---------- 经验库 ---------- */
export function renderExperiences(session) {
  const main = document.getElementById('main');
  const exps = session?.experiences || [];
  const errors = exps.filter((e) => e.type === 'error');
  const positives = exps.filter((e) => e.type === 'positive');

  // 单条经验卡（带移除按钮）
  const expCard = (e) => `
    <div class="exp-item ${esc(e.type)}">
      <span class="icon">${e.type === 'error' ? '⚠️' : '✅'}</span>
      <div style="flex:1;min-width:0;">
        <b>${esc(e.title)}</b>
        <div class="detail">${esc(e.detail)}</div>
        <div class="src">来源：${esc(e.source)} · ${esc((e.at || '').slice(0, 10))}</div>
      </div>
      <button class="exp-x" data-id="${esc(e.id)}" title="移除这条经验">✕</button>
    </div>`;

  main.innerHTML = '';
  const page = el(`
    <div>
      <div class="page-head">
        <h1>🗄️ 我的经验库
          <span class="page-actions"><button class="btn btn-primary btn-sm" id="btn-exp-add">➕ 添加经验</button></span>
        </h1>
        <div class="chip-row">
          <span class="chip chip-green">${positives.length} 条正面经验</span>
          <span class="chip chip-red">${errors.length} 条错误经验</span>
        </div>
        <p class="page-sub">由阶段复盘与手动添加共同沉淀。后续的规划、出题与路径调整都会主动参考；觉得没用的经验可以随时移除。</p>
      </div>

      <div id="exp-add-slot" style="display:none;margin-bottom:16px;"></div>

      ${
        exps.length === 0
          ? `<div class="card chart-empty">${kanshan('idle', 100)}<div>还没有经验记录。完成一次「阶段测验 → 复盘」，或点击右上角手动添加。</div></div>`
          : `<div class="grid-2">
              <div class="card">
                <h3 class="exp-col-title green">📗 正面经验</h3>
                ${positives.length ? positives.map(expCard).join('') : '<p style="color:var(--ink-3);font-size:12.5px;">还没有正面经验——完成一次复盘就会沉淀。</p>'}
              </div>
              <div class="card">
                <h3 class="exp-col-title red">📕 错误经验</h3>
                ${errors.length ? errors.map(expCard).join('') : '<p style="color:var(--ink-3);font-size:12.5px;">还没有错误经验，继续保持！</p>'}
              </div>
            </div>`
      }
    </div>`);

  // 手动添加经验（内联表卡，可收起）
  const addSlot = page.querySelector('#exp-add-slot');
  page.querySelector('#btn-exp-add').addEventListener('click', () => {
    if (addSlot.style.display !== 'none') {
      addSlot.style.display = 'none';
      return;
    }
    addSlot.style.display = '';
    addSlot.innerHTML = `
      <div class="card">
        <h3>➕ 手动添加经验</h3>
        <div class="field">
          <label>类型</label>
          <select id="exp-type">
            <option value="positive">✅ 正面经验（做得对，要保持）</option>
            <option value="error">⚠️ 错误经验（踩过坑，要避免）</option>
          </select>
        </div>
        <div class="field">
          <label>标题</label>
          <input type="text" id="exp-title" maxlength="60" placeholder="如：先看官方文档再动手，效率高" />
        </div>
        <div class="field">
          <label>详情（可选）</label>
          <textarea id="exp-detail" placeholder="为什么有效 / 下次怎么避免"></textarea>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-exp-save">保存到经验库</button>
      </div>`;
    addSlot.querySelector('#btn-exp-save').addEventListener('click', async (e) => {
      const title = addSlot.querySelector('#exp-title').value.trim();
      if (!title) {
        toast('请填写经验标题', 'err');
        return;
      }
      try {
        await api.addExperience({
          type: addSlot.querySelector('#exp-type').value,
          title,
          detail: addSlot.querySelector('#exp-detail').value.trim()
        });
        toast('经验已添加', 'ok');
        const fresh = await api.state();
        renderExperiences(fresh.session);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });

  // 移除经验
  page.querySelectorAll('.exp-x').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api.deleteExperience(btn.dataset.id);
        toast('已移除该经验', 'ok');
        const fresh = await api.state();
        renderExperiences(fresh.session);
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });
  });

  main.appendChild(page);
}
