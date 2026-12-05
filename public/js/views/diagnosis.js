// 澄清与微诊断：日常生活语境下的自然聊天（SSE 流式）+ 流式规划面板
import { api, streamApi } from '../api.js';
import { el, esc, toast, multiline, showOverlay, hideOverlay, kanshan, isCoarse } from '../ui.js';

export function renderDiagnosis(session, navigate) {
  const main = document.getElementById('main');
  if (!session) {
    navigate('#/home');
    return;
  }
  if (session.status === 'planned') {
    navigate('#/plan');
    return;
  }

  main.innerHTML = '';
  const page = el(`
    <div class="stack">
      <div class="page-head">
        <h1>澄清与微诊断 <span class="chip chip-blue">自然聊天 · 流式输出</span></h1>
        <p class="page-sub">AI 会把「${esc(session.goal.text)}」的相关知识融进日常生活场景，像闲聊一样聊几句，就能大致判断你的水平。</p>
      </div>
      <div class="card chat-box">
        <div class="chat-list" id="chat-list"></div>
        <div class="chat-input">
          <textarea id="chat-input" placeholder="随便聊聊，比如说说你平时的做法……（Enter 发送，Shift+Enter 换行）"></textarea>
          <button class="btn btn-primary" id="btn-send">发送</button>
        </div>
      </div>
      <div class="toolbar" style="align-items:center;">
        <button class="btn btn-primary" id="btn-finish" style="font-weight:600;">✋ 我聊够了，直接生成路径</button>
        <span style="color:var(--ink-3);font-size:12px;">一般 2~4 轮即可完成诊断；AI 至多聊 6 轮就会自动收束</span>
      </div>
      <div id="diag-result-slot"></div>
    </div>`);

  const list = page.querySelector('#chat-list');
  const input = page.querySelector('#chat-input');
  const sendBtn = page.querySelector('#btn-send');

  // 混合档（D1=1 类别级目标）：每轮 done 事件随行下发下一层细分方向 chips，点击填入输入框
  function renderSubChips(items) {
    document.querySelector('#sub-chips')?.remove();
    const bar = el(`<div id="sub-chips" class="sub-chips"><span class="lab">往这些细分方向聊聊？</span>${items.map((t) => `<button class="wizard-chip" data-v="${esc(t)}">${esc(t)}</button>`).join('')}</div>`);
    bar.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        input.value = b.dataset.v;
        input.focus();
        bar.remove();
      });
    });
    page.querySelector('.chat-input').before(bar);
  }

  function addMsg(role, content) {
    const isAI = role === 'assistant';
    const msg = el(`
      <div class="msg ${isAI ? 'ai' : 'user'}">
        <div class="avatar">${isAI ? kanshan('idle', 34) : '🙂'}</div>
        <div class="msg-main">
          ${isAI ? '<div class="msg-name">看山</div>' : ''}
          <div class="bubble">${multiline(content)}</div>
        </div>
      </div>`);
    list.appendChild(msg);
    list.scrollTop = list.scrollHeight;
    return msg;
  }

  // 流式气泡：返回 setText 函数（打字机效果）
  function addStreamingMsg() {
    const msg = el(`
      <div class="msg ai" id="streaming-msg">
        <div class="avatar" data-kanshan-avatar>${kanshan('typing', 34)}</div>
        <div class="msg-main">
          <div class="msg-name">看山</div>
          <div class="bubble"><span class="stream-text"></span><span class="stream-cursor"></span></div>
        </div>
      </div>`);
    list.appendChild(msg);
    list.scrollTop = list.scrollHeight;
    const span = msg.querySelector('.stream-text');
    const cursor = msg.querySelector('.stream-cursor');
    return {
      setText(text) {
        span.textContent = text;
        list.scrollTop = list.scrollHeight;
      },
      finalize(text) {
        cursor.remove();
        span.textContent = text;
        const img = msg.querySelector('[data-kanshan-avatar] img');
        if (img) img.src = '/img/kanshan/idle.gif';
        msg.removeAttribute('id');
        list.scrollTop = list.scrollHeight;
      }
    };
  }

  function showDiagnosisResult(diagnosis) {
    const slot = page.querySelector('#diag-result-slot');
    // 结果卡与流式规划面板平级渲染（stack 控制间距），避免卡中卡嵌套
    slot.innerHTML = `
      <div class="stack">
        <div class="card">
          <h3>🔍 微诊断结果</h3>
          <div class="diag-result">
            <div class="diag-cell"><div class="k">评估等级</div><div class="v"><span class="big">${esc(diagnosis.level)}</span></div></div>
            <div class="diag-cell"><div class="k">预估掌握程度</div><div class="v"><span class="big">${diagnosis.percent}%</span></div></div>
            <div class="diag-cell"><div class="k">已掌握</div><div class="v">${diagnosis.mastered?.length ? esc(diagnosis.mastered.join('、')) : '—'}</div></div>
            <div class="diag-cell"><div class="k">薄弱点</div><div class="v">${diagnosis.weak?.length ? esc(diagnosis.weak.join('、')) : '—'}</div></div>
          </div>
          ${diagnosis.notes ? `<p style="color:var(--ink-2);font-size:13px;margin-top:12px;">${esc(diagnosis.notes)}</p>` : ''}
          <div style="margin-top:16px;text-align:center;">
            <button class="btn btn-primary btn-lg" id="btn-generate">基于诊断结果，生成我的学习路径 →</button>
            <p style="color:var(--ink-3);font-size:12px;margin-top:8px;">AI 会先实时展示规划思路，再生成完整路径（约 30~60 秒）</p>
          </div>
        </div>
        <div id="plan-stream-slot"></div>
      </div>`;
    slot.querySelector('#btn-generate').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'AI 规划中，请看下方实时思路 ↓';

      // 流式规划面板：思路逐字展示，完成后自动跳转
      const streamSlot = slot.querySelector('#plan-stream-slot');
      streamSlot.innerHTML = `
        <div class="card stream-panel">
          <h3>🐾 看山的规划思路 <span class="typing-inline">实时生成中<span class="stream-cursor"></span></span></h3>
          <div class="stream-text-body" id="plan-narration"></div>
        </div>`;
      streamSlot.scrollIntoView({ behavior: 'smooth' });
      const narration = streamSlot.querySelector('#plan-narration');

      try {
        await streamApi('/plan/generate/stream', {}, (ev) => {
          if (ev.type === 'delta') {
            narration.textContent = ev.text;
            streamSlot.scrollIntoView({ block: 'end' });
          } else if (ev.type === 'plan') {
            streamSlot.querySelector('h3').innerHTML = '✅ 看山规划完成，正在跳转…';
            toast('学习路径已生成！', 'ok');
            setTimeout(() => navigate('#/plan'), 600);
          } else if (ev.type === 'error') {
            streamSlot.querySelector('h3').innerHTML = '❌ 看山走神了，重试一下？';
            narration.insertAdjacentHTML('beforeend', `<p style="color:var(--red);font-size:13px;margin-top:8px;">${esc(ev.message)}</p>`);
            btn.disabled = false;
            btn.textContent = '重试生成';
          }
        });
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
        btn.textContent = '重试生成';
      }
    });
    slot.scrollIntoView({ behavior: 'smooth' });
  }

  async function send() {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    addMsg('user', text);
    sendBtn.disabled = true;
    input.disabled = true;
    const bubble = addStreamingMsg();
    try {
      await streamApi('/diagnosis/message/stream', { text }, (ev) => {
        if (ev.type === 'delta') {
          bubble.setText(ev.text);
        } else if (ev.type === 'done') {
          bubble.finalize(ev.reply);
          if (ev.done && ev.diagnosis) {
            input.disabled = true;
            sendBtn.disabled = true;
            showDiagnosisResult(ev.diagnosis);
          } else {
            input.disabled = false;
            sendBtn.disabled = false;
            if (!isCoarse()) input.focus(); // 触屏不自动弹键盘，遮挡首屏
          }
        } else if (ev.type === 'subdirections') {
          renderSubChips(ev.subDirections);
        } else if (ev.type === 'error') {
          bubble.finalize('（出错了：' + ev.message + '）');
          toast(ev.message, 'err');
          input.disabled = false;
          sendBtn.disabled = false;
        }
      });
    } catch (err) {
      toast(err.message, 'err');
      input.disabled = false;
      sendBtn.disabled = false;
    }
  }

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    // 触屏：Enter 保持默认换行（软键盘回车即换行意图），发送只走按钮；桌面仍 Enter 即发
    if (e.key === 'Enter' && !e.shiftKey && !isCoarse()) {
      e.preventDefault();
      send();
    }
  });

  page.querySelector('#btn-finish').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    showOverlay('看山正在总结诊断结论…');
    try {
      const out = await api.diagnosisFinish();
      showDiagnosisResult(out.diagnosis);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      hideOverlay();
      btn.disabled = false;
    }
  });

  // 渲染已有消息
  (session.diagnosisChat || []).forEach((m) => addMsg(m.role, m.content));
  // 混合档：建计划时已生成的候选子方向随页面挂载渲染
  if (session.goal?.subDirections?.length && session.status === 'diagnosing') {
    renderSubChips(session.goal.subDirections);
  }
  if (session.status === 'diagnosed' && session.diagnosis) {
    showDiagnosisResult(session.diagnosis);
  }

  main.appendChild(page);
  if (session.status === 'diagnosing' && !isCoarse()) input.focus(); // 触屏不自动弹键盘
}
