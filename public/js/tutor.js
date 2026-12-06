// 答疑坊：内容区左下角悬浮球 + 左侧滑出面板。两种工作方式：
// 快答——知道学习上下文的轻量问答，不落库、不写掌握度；
// 改计划——学生说想怎么改，看山先聊清楚再给「建议这样改」卡片，学生点「应用修改」才落库（/plan/changes）。
// 对话历史仅保留最近 12 条。
import { api, streamApi, getToken } from './api.js';
import { el, esc, toast, kanshan, isCoarse } from './ui.js';

let context = { planTitle: '', goalText: '', stageName: '', topics: [], todos: [], outline: [] };
let history = []; // {role, content}
let busy = false;
let lastText = '';
let fab = null;
let panel = null;
let initialized = false;
// 气泡按纯文本渲染：兜底剥掉模型偶发的 markdown 加粗 / 行内代码符号
const plain = (s) => String(s).replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

// 由 app.js 在每次路由后同步当前学习上下文；未登录（session=null）时隐藏入口
export function setTutorContext(session) {
  if (!initialized) return;
  const loggedIn = Boolean(getToken()) && session;
  fab.hidden = !loggedIn;
  if (!loggedIn) {
    panel.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
    return;
  }
  context = {
    planTitle: session?.plan?.title || '',
    goalText: session?.goal?.text || '',
    stageName: '',
    topics: [],
    todos: [],
    // 计划轮廓（阶段 + 知识点）：改计划时服务端会以自己库里带真实 id 的轮廓为准，这里只做展示兜底
    outline: (session?.plan?.stages || []).map((s) => ({
      id: s.id,
      name: s.name,
      weeks: s.weeks,
      status: s.status,
      topics: (s.topics || []).map((t) => ({ id: t.id, name: t.name, hours: t.hours, mastery: t.mastery }))
    }))
  };
  const stage = (session?.plan?.stages || []).find((s) => location.hash.startsWith(`#/learn/${s.id}`) || location.hash.startsWith(`#/quiz/${s.id}`))
    || (session?.plan?.stages || []).find((s) => s.status === 'learning')
    || (session?.plan?.stages || [])[0];
  if (stage) {
    context.stageName = stage.name;
    context.topics = (stage.topics || []).map((t) => t.name);
    // 带上该阶段未完成的 TodoList（让答疑坊知道你正卡在哪一步）
    context.todos = (stage.topics || [])
      .flatMap((t) => (t.todos || []).filter((td) => !(td && typeof td === 'object' && td.done)).map((td) => (td && typeof td === 'object' ? td.text : td)))
      .slice(0, 8);
  }
  const chip = panel.querySelector('#tutor-ctx');
  if (chip) {
    chip.innerHTML = context.planTitle
      ? `正在学：《${esc(context.planTitle)}》${context.stageName ? ` · 阶段「${esc(context.stageName)}」` : ''}`
      : esc(context.goalText || '还没有学习计划，也可以随便问～');
  }
}

// 打开答疑坊（阶段详情页「跟看山说想怎么改」用）；prefill 可预填一句
export function openTutor(prefill = '') {
  if (!initialized) return;
  panel.classList.add('open');
  fab.setAttribute('aria-expanded', 'true');
  const input = panel.querySelector('#tutor-input');
  if (prefill) input.value = prefill;
  if (isCoarse()) panel.querySelector('.tutor-close').focus();
  else input.focus();
}

export function initTutor() {
  if (initialized) return;
  initialized = true;

  fab = el(`<button class="tutor-fab" aria-label="答疑坊" aria-expanded="false" aria-controls="tutor-panel">🎓<span>答疑</span></button>`);
  panel = el(`
    <div class="tutor-panel" id="tutor-panel" role="region" aria-label="答疑坊">
      <div class="tutor-head">
        <div style="min-width:0;">
          <b>🎓 答疑坊 <span class="chip chip-blue">简短快答 · 找资料 / 改计划直接说</span></b>
          <div class="tutor-ctx" id="tutor-ctx">遇到不懂的概念或术语，随时问看山～</div>
        </div>
        <button class="tutor-close" title="收起">✕</button>
      </div>
      <div class="chat-list tutor-list" id="tutor-list">
        <div class="msg ai">
          <div class="avatar">${kanshan('greet', 34)}</div>
          <div class="msg-main">
            <div class="msg-name">看山</div>
            <div class="bubble">我是答疑坊的看山～概念术语不懂就问，我简短说；想找学习资料也可以直接说，我会去知乎帮你翻真实的回答和文章；想调整学习计划也可以直接告诉我，先商量好改法，你点头了我再改。</div>
          </div>
        </div>
      </div>
      <div class="chat-input">
        <textarea aria-label="给答疑坊的问题" id="tutor-input" placeholder="比如：「loc 和 iloc 有什么区别？」「找找知乎上循环入门的资料」${isCoarse() ? '' : '（Enter 发送）'}"></textarea>
        <button class="btn btn-primary" id="tutor-send">发送</button>
      </div>
    </div>`);
  document.getElementById('app-return').appendChild(fab);
  document.body.appendChild(panel);
  fab.hidden = true; // 等 app.js 首次同步上下文后再决定显隐

  const list = panel.querySelector('#tutor-list');
  const input = panel.querySelector('#tutor-input');
  const sendBtn = panel.querySelector('#tutor-send');

  const close = () => {
    panel.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
    fab.focus();
  };
  fab.addEventListener('click', () => panel.classList.contains('open') ? close() : openTutor());
  panel.querySelector('.tutor-close').addEventListener('click', close);
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  function addMsg(role, content) {
    const isAI = role === 'assistant';
    const msg = el(`
      <div class="msg ${isAI ? 'ai' : 'user'}">
        <div class="avatar">${isAI ? kanshan('idle', 34) : '🙂'}</div>
        <div class="msg-main">
          ${isAI ? '<div class="msg-name">看山</div>' : ''}
          <div class="bubble">${esc(content)}</div>
        </div>
      </div>`);
    list.appendChild(msg);
    list.scrollTop = list.scrollHeight;
    return msg;
  }

  function addStreamingMsg() {
    const msg = el(`
      <div class="msg ai">
        <div class="avatar" data-tutor-avatar>${kanshan('typing', 34)}</div>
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
      host: msg.querySelector('.msg-main'),
      setText(t) {
        lastText = t;
        span.textContent = plain(t);
        list.scrollTop = list.scrollHeight;
      },
      finalize(t) {
        cursor.remove();
        span.textContent = plain(t);
        const img = msg.querySelector('[data-tutor-avatar] img');
        if (img) img.src = '/img/kanshan/idle.gif';
        list.scrollTop = list.scrollHeight;
      }
    };
  }

  // 「看山从知乎翻到的内容」卡片：真实链接，点击直达原回答
  function renderSources(host, items) {
    const card = el(`
      <div class="tutor-sources">
        <div class="ts-head">📚 看山从知乎翻到的内容 <span class="chip chip-gray">${items.length} 条 · 点击直达</span></div>
        ${items
          .map(
            (s) => `
          <a class="ts-item" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">
            <b>[${s.idx}] ${esc(s.title)}</b>
            <span>${esc(s.author || '知乎用户')}${s.votes ? ` · 赞同 ${s.votes}` : ''}</span>
          </a>`
          )
          .join('')}
      </div>`);
    host.appendChild(card);
    list.scrollTop = list.scrollHeight;
  }

  // 「建议这样改」卡片：逐条列出改动，「应用修改」才落库，「先不改」则折叠
  function renderProposal(host, prop) {
    const card = el(`
      <div class="tutor-proposal">
        <div class="tp-head">📝 看山建议这样改 <span class="chip chip-amber">待确认</span></div>
        ${
          prop.items?.length
            ? `<ul>${prop.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`
            : '<div class="tp-skipped">看山这次的方案没能对应到现有的阶段或知识点，换个说法再说一次？</div>'
        }
        ${prop.skipped?.length ? `<div class="tp-skipped">另有 ${prop.skipped.length} 处没法改：${esc(prop.skipped[0])}</div>` : ''}
        <div class="tp-actions">
          <button class="btn btn-primary btn-sm" data-tp="apply" ${prop.changes?.length ? '' : 'disabled'}>✅ 应用修改</button>
          <button class="btn btn-ghost btn-sm" data-tp="skip">先不改</button>
        </div>
      </div>`);
    host.appendChild(card);
    list.scrollTop = list.scrollHeight;

    const applyBtn = card.querySelector('[data-tp="apply"]');
    applyBtn.addEventListener('click', async () => {
      applyBtn.disabled = true;
      applyBtn.textContent = '正在应用…';
      try {
        const out = await api.planChanges(prop.changes, 'tutor');
        card.classList.add('done');
        card.innerHTML = `
          <div class="tp-head">✅ 已应用 ${out.applied.length} 处修改 <span class="chip chip-green">已保存</span></div>
          ${out.applied.length ? `<ul>${out.applied.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
          ${out.skipped?.length ? `<div class="tp-skipped">${out.skipped.length} 处没生效：${esc(out.skipped[0].reason)}</div>` : ''}
          <div class="tp-actions"><a class="btn btn-outline btn-sm" href="#/stages">查看阶段详情</a><a class="btn btn-ghost btn-sm" href="#/plan/edit">继续在编辑器里调整</a></div>`;
        toast('计划已按看山的方案修改', 'ok');
        // 不改地址地重新路由一次：刷新当前页面与答疑坊的计划上下文
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      } catch (err) {
        applyBtn.disabled = false;
        applyBtn.textContent = '✅ 应用修改';
        toast(err.message, 'err');
      }
    });
    card.querySelector('[data-tp="skip"]').addEventListener('click', () => {
      card.classList.add('ignored');
      card.querySelector('.tp-actions').innerHTML = '<span class="pe-hint">已忽略，想改的时候再说～</span>';
    });
  }

  async function send() {
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    addMsg('user', text);
    busy = true;
    sendBtn.disabled = true;
    input.disabled = true;
    lastText = '';
    const bubble = addStreamingMsg();
    let proposal = null;
    let searchItems = null;
    let searchHint = null;
    try {
      await streamApi('/tutor/ask/stream', { question: text, history: history.slice(-12), context }, (ev) => {
        if (ev.type === 'delta') {
          if (searchHint) { searchHint.remove(); searchHint = null; }
          bubble.setText(ev.text);
        } else if (ev.type === 'searching') {
          searchHint = el('<div class="tutor-searching">🔍 看山正在翻知乎…</div>');
          bubble.host.appendChild(searchHint);
          list.scrollTop = list.scrollHeight;
        } else if (ev.type === 'sources') {
          searchItems = ev.items || [];
          if (searchHint) { searchHint.remove(); searchHint = null; }
        } else if (ev.type === 'proposal') {
          proposal = ev;
        } else if (ev.type === 'done') {
          if (searchHint) { searchHint.remove(); searchHint = null; }
          const reply = lastText || (proposal ? '我想到一个改法，你看这样行不行：' : '（看山走神了，再问一次？）');
          bubble.finalize(reply);
          history.push({ role: 'user', content: text }, { role: 'assistant', content: reply });
          history = history.slice(-12);
          if (proposal) renderProposal(bubble.host, proposal);
          if (searchItems?.length) renderSources(bubble.host, searchItems);
        } else if (ev.type === 'error') {
          bubble.finalize('（出错了：' + ev.message + '）');
          toast(ev.message, 'err');
        }
      });
    } catch (err) {
      bubble.finalize('（网络异常：' + (err?.message || '请求失败') + '）');
      toast(err?.message || '请求失败', 'err');
    } finally {
      busy = false;
      sendBtn.disabled = false;
      input.disabled = false;
      if (!isCoarse()) input.focus(); // 触屏不自动弹键盘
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
}
