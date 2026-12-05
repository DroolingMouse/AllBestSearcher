// Clarify 层（GCS 之前的方向澄清层）：对话式方向搜索。
// 两个使用面共享 mountClarifyRounds 渲染引擎：
//   1) 独立页 #/clarify（用户选择权：想主动找方向的人直接用）
//   2) 新建计划向导的内嵌澄清兜底（提交的目标过模糊时自动插入）
// 职责边界：Clarify 只负责把模糊欲望收敛成候选目标；能不能诊断由 clarity.js 的 D1 硬门决定。
// 素材合规：候选引用收藏/关注/兴趣画像素材来自用户授权或手工录入；无素材时如实标注"通用方向"。
import { api, authApi, setToken } from '../api.js';
import { el, esc, toast, kanshan, isCoarse } from '../ui.js';

const MAX_ROUNDS = 8;

// 页面级入口（桌面双栏：左=聊天流，右=候选方向，两栏定高各自滚动）
export function renderClarifyPage(navigate) {
  const main = document.getElementById('main');
  main.innerHTML = '';
  const page = el(`
    <div class="clarify-page">
      <div class="page-head">
        <h1>🧭 方向澄清
          <span class="page-actions"><a class="btn btn-outline btn-sm" href="#/home">← 返回</a></span>
        </h1>
        <p class="page-sub">不用一次说清要学什么——看山结合你的知乎兴趣给你候选方向，聊着聊着就清楚了。</p>
      </div>
      <div class="clarify-layout">
        <div class="card chat-box">
          <div class="chat-list" id="clarify-chat"></div>
          <div class="chat-input">
            <textarea id="clarify-input" placeholder="随便说说你的感觉，或点右边候选的编号……${isCoarse() ? '' : '（Enter 发送）'}"></textarea>
            <button class="btn btn-primary" id="clarify-send">发送</button>
          </div>
          <div style="display:flex;justify-content:space-between;color:var(--ink-3);font-size:11.5px;padding:8px 12px;">
            <span id="clarify-round">第 0 / ${MAX_ROUNDS} 轮</span>
            <span>候选标 🎯 即可直接作为学习目标</span>
          </div>
        </div>
        <div class="card clarify-side">
          <div class="clarify-side-head"><span>🧭 候选方向</span><span class="hint">点「往这个方向走」继续细化</span></div>
          <div class="clarify-side-body" id="clarify-extra"></div>
        </div>
      </div>
    </div>`);
  main.appendChild(page);

  const chat = page.querySelector('#clarify-chat');
  const extra = page.querySelector('#clarify-extra');
  const input = page.querySelector('#clarify-input');
  const sendBtn = page.querySelector('#clarify-send');
  const roundEl = page.querySelector('#clarify-round');

  // 左栏开场：避免授权门期间聊天区全空
  chat.appendChild(msgAi('我是看山——右边的候选方向会从我们的对话里一层层长出来，随时也可以直接打字告诉我你的感觉。'));

  mountClarifyRounds(extra, {
    returnTo: 'clarify',
    seedHint: '（看山会先读你的兴趣画像与素材）',
    onBubble: (html) => {
      chat.appendChild(msgAi(html));
      chat.scrollTop = chat.scrollHeight;
    },
    onRound: (round) => {
      roundEl.textContent = `第 ${round} / ${MAX_ROUNDS} 轮`;
    },
    onConfirm: async (goal) => {
      // 确认目标 → 交给向导走剩余步骤（现状/节奏/出发）
      sessionStorage.setItem('plan_new_seed', goal);
      toast('方向已确认，继续把计划建起来', 'ok');
      navigate('#/new-plan');
    },
    input,
    sendBtn
  });
}

// 看山消息气泡（左右两栏共用的聊天行模板）
function msgAi(html) {
  return el(`<div class="msg ai"><div class="avatar">${kanshan('idle', 34)}</div><div class="msg-main"><div class="msg-name">看山</div><div class="bubble">${html}</div></div></div>`);
}

/* ---------- 共享澄清渲染引擎（独立页与向导内嵌都调用） ----------
   container：挂载点；opts.onConfirm(goal)：候选确认后回调；opts.returnTo：授权回跳标记；
   opts.onBubble(html)：看山气泡渲染钩子（独立页用聊天流，向导内嵌用就地渲染）；
   opts.onRound(n)：轮次更新钩子；opts.input/sendBtn：外部输入框（可选，缺省用内置迷你输入）。 */
export function mountClarifyRounds(container, opts = {}) {
  const onBubble = opts.onBubble || ((html) => {
    container.innerHTML = '';
    container.appendChild(el(`<div class="clarify-bubble">${html}</div>`));
  });
  const onRound = opts.onRound || (() => {});

  async function renderAuthGate() {
    container.innerHTML = `
      <div class="clarify-auth">
        <div style="font-size:15px;font-weight:800;margin-bottom:6px;">把方向建立在你真实的兴趣上</div>
        <p style="color:var(--ink-2);font-size:12.5px;line-height:1.6;margin:0 0 12px;">
          结合你的知乎收藏、关注与兴趣画像，看山才能给出真正属于你的候选方向——授权约 10 秒。<br/>
          <span style="color:var(--ink-3);">不想授权也可以随便聊聊（方向会是通用版）。</span>
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary" data-act="auth">🔗 授权知乎账号，定制我的方向</button>
          <button class="btn btn-outline" data-act="skip">先不用，随便聊聊</button>
        </div>
      </div>`;
    container.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        if (btn.dataset.act === 'skip') {
          sessionStorage.setItem('clarify_declined', '1');
          await nextTurn('');
          return;
        }
        try {
          const out = await api.oauthAuthorize(opts.returnTo || 'clarify');
          if (out.status === 'not_configured') {
            toast(out.message, 'err');
            btn.disabled = false;
            return;
          }
          location.href = out.url; // 知乎授权 → 回调 → 按 returnTo 回到本页（素材已就位）
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
        }
      });
    });
  }

  async function nextTurn(userInput = '') {
    container.querySelectorAll('.clarify-esc, .clarify-cand-card, .clarify-loading, .clarify-auth')?.forEach((n) => n.remove());
    const loading = el(`<div class="clarify-loading" style="color:var(--ink-3);font-size:12.5px;padding:6px 0;">看山正在结合你的兴趣想方向……</div>`);
    container.appendChild(loading);
    try {
      const out = await api.clarifyNext(userInput);
      loading.remove();
      if (out.quotaExhausted || out.exhausted) {
        renderEscape(out);
        return;
      }
      onRound(out.round || 0);
      // 看山对话气泡（候选以编号呈现）
      const bubbleText = out.reply || '这几个方向里，哪个更接近你的感觉？';
      onBubble(esc(bubbleText).replaceAll(/([①②③④⑤])/g, '<b>$1</b>'));
      // 候选卡：promoted 候选优先置顶
      const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';
      const sorted = [...(out.candidates || [])].sort((a, b) => (b.promoted ? 1 : 0) - (a.promoted ? 1 : 0));
      const cardWrap = el(`<div class="clarify-cand-card"></div>`);
      sorted.forEach((c, idx) => {
        // 晋升以服务端判定为准（含"用户已表态"前置条件），前端不重新推导
        const promoted = Boolean(c.promoted);
        const numLabel = promoted
          ? '<span class="chip chip-green">🎯 这可以定为目标了</span>'
          : `<b>${CIRCLED[idx] || idx + 1}</b>`;
        const card = el(`
          <div class="wiz-chip-card ${promoted ? 'promoted' : ''}">
            <div class="head">${numLabel}<span class="title">${esc(c.title)}</span></div>
            <div class="why">${esc(c.why)}</div>
            <div class="goal-row">
              <code>${esc(c.goal)}</code>
              ${promoted ? '<button class="btn btn-primary btn-sm" data-use>就用它，继续建计划</button>' : '<button class="btn btn-outline btn-sm" data-deep>往这个方向走 →</button>'}
            </div>
          </div>`);
        card.querySelector('[data-deep]')?.addEventListener('click', () => nextTurn(c.title));
        card.querySelector('[data-use]')?.addEventListener('click', () => {
          if (opts.onConfirm) opts.onConfirm(c.goal);
        });
        cardWrap.appendChild(card);
      });
      container.appendChild(cardWrap);
    } catch (err) {
      loading.remove();
      const box = el(`<div class="clarify-esc" style="color:var(--red);font-size:12.5px;padding:6px 0;">${esc(err.message)}　<button class="btn btn-outline btn-sm" data-retry>重试</button></div>`);
      box.querySelector('[data-retry]').addEventListener('click', () => nextTurn(userInput));
      container.appendChild(box);
    }
  }

  // 逃生口：手输目标（额度/轮数耗尽或用户想直接写）
  function renderEscape(out) {
    onRound(out.round || MAX_ROUNDS);
    const wrap = el(`
      <div class="clarify-esc">
        <div style="font-weight:700;margin-bottom:6px;">✍️ 直接写下你的目标</div>
        <textarea class="wiz-textarea" data-goal maxlength="300" placeholder="试着写一句：想学会……">${esc(bestGuessGoal(out))}</textarea>
        <div style="display:flex;gap:8px;margin-top:8px;">
          <button class="btn btn-primary btn-sm" data-use>就用这个目标 →</button>
          <span style="color:var(--ink-3);font-size:11.5px;align-self:center;">${out.quotaExhausted ? '今日澄清额度已用完，明天再来继续聊' : '探索轮数已达上限'}——也可以先收藏稍后再定</span>
        </div>
      </div>`);
    wrap.querySelector('[data-use]').addEventListener('click', () => {
      const goal = wrap.querySelector('[data-goal]').value.trim();
      if (goal.length < 4) {
        toast('目标至少写 4 个字', 'err');
        return;
      }
      if (opts.onConfirm) opts.onConfirm(goal);
    });
    container.appendChild(wrap);
  }

  function bestGuessGoal(out) {
    const promoted = (out.candidates || []).find((c) => c.promoted);
    if (promoted) return promoted.goal;
    const top = (out.candidates || []).sort((a, b) => (b.relevance || 0) - (a.relevance || 0))[0];
    return top ? top.goal : '';
  }

  // 启动：无指纹且未明确拒绝过 → 先过授权门；否则直接进入第一轮
  (async () => {
    try {
      const declined = Boolean(sessionStorage.getItem('clarify_declined'));
      if (!declined) {
        const fp = await api.myFingerprint();
        if (!fp.fingerprint) {
          await renderAuthGate();
          return;
        }
      }
    } catch {
      /* 状态不可知时按有指纹路径走，服务端会如实处理 */
    }
    await nextTurn('');
  })();

  // 外部输入框（独立页）：Enter 发送
  if (opts.input && opts.sendBtn) {
    const submit = () => {
      const v = opts.input.value.trim();
      if (!v) return;
      opts.input.value = '';
      nextTurn(v);
    };
    opts.sendBtn.addEventListener('click', submit);
    opts.input.addEventListener('keydown', (e) => {
      // 触屏：Enter 保持默认换行（软键盘回车即换行意图），发送只走按钮；桌面仍 Enter 即发
      if (e.key === 'Enter' && !e.shiftKey && !isCoarse()) {
        e.preventDefault();
        submit();
      }
    });
  }

  return { nextTurn };
}
