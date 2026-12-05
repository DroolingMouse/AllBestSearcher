// 阶段测验：自然聊天式（SSE 流式）/ AI 出题式，结果自动回写掌握度
import { api, streamApi } from '../api.js';
import { el, esc, toast, showOverlay, hideOverlay, multiline, masteryLevel, kanshan, celebrate, isCoarse } from '../ui.js';

export function renderQuiz(session, navigate, refresh, stageId) {
  const main = document.getElementById('main');
  const stage = session?.plan?.stages.find((s) => s.id === stageId);
  if (!stage) {
    navigate('#/stages');
    return;
  }

  // 已有进行中的测验则直接进入对应界面
  const activeQuiz = [...session.quizzes].reverse().find((q) => q.stageId === stage.id && q.status === 'active');

  main.innerHTML = '';
  const page = el(`
    <div>
      <div class="page-head">
        <h1>✏️ 阶段测验 · ${esc(stage.name)}
          <span class="page-actions">
            ${session.plan.stages.length > 1 ? `<select class="stage-switch" id="quiz-stage-switch" title="切换测验阶段">${session.plan.stages.map((s, i) => `<option value="${esc(s.id)}" ${s.id === stage.id ? 'selected' : ''}>${i + 1}. ${esc(s.name)}</option>`).join('')}</select>` : ''}
            <a class="btn btn-outline btn-sm" href="#/stages">← 返回路径</a>
          </span>
        </h1>
        <p class="page-sub">选择测验方式：测验完成后，AI 会按知识点评分并<b>自动回写掌握度</b>，之后可一键动态调整路径。</p>
      </div>
      <div class="grid-2" id="mode-picker">
        <div class="card mode-card" data-mode="real">
          <h3>📮 以答代考 · 知乎真题
            <span class="chip chip-green">最贴近实战</span>
          </h3>
          <p style="color:var(--ink-2);font-size:13px;">看山去知乎挑一道真实问题，你写回答草稿自测，AI 对照这道题下已有的知乎回答来预审，之后一键去知乎发布——用真实输出检验掌握程度。</p>
          <span class="chip chip-blue">知乎开放平台 · 问题发现 · 回答摘要 · 直答复核</span>
        </div>
        <div class="card mode-card" data-mode="questions">
          <h3>📝 看山出题式测验</h3>
          <p style="color:var(--ink-2);font-size:13px;">看山针对本阶段知识点出 5 道题（3 单选 + 2 简答），还会针对你的历史错误经验出巩固题。</p>
          <span class="chip chip-amber">更全面 · 传统一些</span>
        </div>
        <div class="card mode-card" data-mode="chat">
          <h3>💬 自然聊天式测验</h3>
          <p style="color:var(--ink-2);font-size:13px;">AI 通过对话逐个考察本阶段知识点，像平时交流一样，3~4 轮后给出评分。</p>
          <span class="chip chip-amber">轻松 · 无压力</span>
        </div>
      </div>
      <div id="rec-hint" class="hint" style="display:none;margin-top:-6px;">🧠 看山正在判断这个阶段偏理论还是偏实践，为你挑合适的考察方式…</div>
      <div id="quiz-area"></div>
    </div>`);

  const area = page.querySelector('#quiz-area');

  // 阶段切换：切换后由各阶段自己的"进行中测验恢复"逻辑接管
  const qSwitch = page.querySelector('#quiz-stage-switch');
  if (qSwitch) {
    qSwitch.addEventListener('change', (e) => {
      const target = e.currentTarget.value;
      if (target && target !== stage.id) navigate(`#/quiz/${target}`);
    });
  }

  // 知乎能力未配置时置灰以答代考（其余方式不受影响）
  api.zhihuQuota().then((out) => {
    if (out && out.configured === false) {
      const realCard = page.querySelector('.mode-card[data-mode="real"]');
      if (realCard) {
        realCard.classList.add('is-disabled');
        realCard.querySelector('.chip')?.replaceChildren('未配置知乎密钥');
      }
    }
  }).catch(() => {});

  /* ---- 智能推荐：按目标/阶段的理论·实践属性动态高亮推荐考察方式 ----
     服务端在 recommend-config 里已按「实践型→real、理论型→questions」判断并落库 stage.assessRec；
     有缓存直接秒出，无缓存则后台请求一次（服务端落库后下次进页不再烧 LLM） */
  const MODE_CHIP_DEFAULTS = {
    real: { cls: 'chip chip-green', text: '最贴近实战' },
    questions: { cls: 'chip chip-amber', text: '更全面 · 传统一些' },
    chat: { cls: 'chip chip-amber', text: '轻松 · 无压力' }
  };
  function applyRecommendation(rec) {
    page.querySelector('#rec-hint')?.remove();
    if (!rec || !MODE_CHIP_DEFAULTS[rec.mode]) return;
    const cards = [...page.querySelectorAll('.mode-card')];
    cards.forEach((card) => {
      card.classList.remove('mode-primary');
      const def = MODE_CHIP_DEFAULTS[card.dataset.mode];
      const chip = card.querySelector('h3 .chip');
      if (chip && def) {
        chip.className = def.cls;
        chip.textContent = def.text;
      }
      card.querySelector('.rec-reason')?.remove();
    });
    const target = page.querySelector(`.mode-card[data-mode="${rec.mode}"]`);
    if (!target || target.classList.contains('is-disabled')) return;
    target.classList.add('mode-primary');
    const chip = target.querySelector('h3 .chip');
    const kindTxt = rec.kind === 'practice' ? '偏实践' : rec.kind === 'theory' ? '偏理论' : '';
    if (chip) {
      chip.className = 'chip chip-green';
      chip.textContent = `看山推荐${kindTxt ? ` · ${kindTxt}` : ''}`;
    }
    const reason = String(rec.reason || '').trim();
    if (reason) {
      const hint = document.createElement('div');
      hint.className = 'rec-reason';
      hint.style.cssText = 'margin-top:8px;color:var(--primary);font-size:12px;';
      hint.textContent = `💡 ${reason}`;
      target.appendChild(hint);
    }
  }
  const cachedRec = stage.assessRec;
  if (cachedRec && cachedRec.mode) {
    applyRecommendation(cachedRec);
  } else {
    page.querySelector('#rec-hint')?.style.setProperty('display', '');
    api.quizRecommendConfig(stage.id).then(applyRecommendation).catch(() => {
      page.querySelector('#rec-hint')?.remove();
    });
  }

  page.querySelectorAll('.mode-card').forEach((card) => {
    card.addEventListener('click', async () => {
      const mode = card.dataset.mode;
      if (mode === 'questions') {
        // 出题式先进配置面板：题型×数量 + 判分严格度（可让 AI 推荐）
        page.querySelector('#mode-picker').style.display = 'none';
        renderQuizConfig();
        return;
      }
      showOverlay(mode === 'real' ? '看山正在知乎挑真题…' : '看山测验官正在准备开场问题…', mode === 'real' ? '提炼关键词 → 检索真实问题 → 严格选题（约 20 秒）' : '会参考你的历史错误经验');
      try {
        const out = await api.quizStart(stage.id, mode);
        hideOverlay();
        if (mode === 'chat') renderChatQuiz(out.quiz);
        else if (out.status === 'empty') {
          // 推荐兜底：真题没挑到时自动转入出题式配置（不再让用户手动返回换方式）
          if (mode === 'real') {
            toast(out.message || '没挑到合适的知乎真题，已为你切到 AI 出题', 'err');
            page.querySelector('#mode-picker').style.display = 'none';
            renderQuizConfig();
            return;
          }
          renderRealEmpty(out.message);
        }
        else renderRealPick(out.quiz);
      } catch (err) {
        hideOverlay();
        toast(err.message, 'err');
      }
    });
  });

  /* ---- 出题式：配置面板（题型×数量 + 判分严格度 + AI 推荐） ---- */
  const TYPE_NAMES = { choice: '单选', multi: '多选', blank: '填空', judge: '判断', short: '简答', answer: '解答' };

  function renderQuizConfig() {
    area.innerHTML = '';
    const counts = { choice: 3, multi: 0, blank: 1, judge: 1, short: 1, answer: 0 };
    const box = el(`
      <div class="card">
        <h3>⚙️ 测验配置
          <span class="chip chip-blue">题型数量自定义</span>
          <button class="btn btn-outline btn-sm" id="btn-config-back" style="margin-left:auto;">← 返回方式选择</button>
        </h3>
        <p style="color:var(--ink-2);font-size:13px;">看山会先判断你的目标是<b>理论型</b>还是<b>实践型</b>：实践型目标将按【任务驱动】命题（给项目场景，问怎么做）。也可以直接让看山推荐配置。</p>
        <div class="qtype-grid">
          ${Object.keys(TYPE_NAMES)
            .map(
              (t) => `
            <div class="qtype-row">
              <span class="qtype-name">${TYPE_NAMES[t]}</span>
              <button class="qtype-btn" data-t="${t}" data-d="-1">−</button>
              <span class="qtype-count" data-t="${t}">${counts[t]}</span>
              <button class="qtype-btn" data-t="${t}" data-d="1">＋</button>
            </div>`
            )
            .join('')}
          <div class="qtype-total">总题数：<b id="qtype-total-n">6</b> / 20</div>
        </div>
        <div class="field" style="margin-top:12px;">
          <label>判分严格度</label>
          <select id="quiz-strict" class="stage-switch" style="width:100%;">
            <option>宽松</option>
            <option selected>适中</option>
            <option>严格</option>
            <option>精进</option>
            <option>苛刻</option>
          </select>
          <div class="hint" style="margin-top:6px;">宽松 = 要点对就给分；苛刻 = 吹毛求疵，满分极难</div>
        </div>
        <div class="toolbar">
          <button class="btn btn-outline btn-sm" id="btn-recommend">🎲 让看山推荐配置</button>
          <span id="recommend-reason" style="color:var(--ink-3);font-size:12px;flex:1;"></span>
          <button class="btn btn-primary btn-lg" id="btn-start-config">按此配置开始测验</button>
        </div>
        <div id="recommend-mode-slot" style="margin-top:10px;"></div>
      </div>`);
    area.appendChild(box);

    const totalN = () => Object.values(counts).reduce((a, b) => a + b, 0);
    const refreshCounts = () => {
      box.querySelectorAll('.qtype-count').forEach((elc) => {
        elc.textContent = counts[elc.dataset.t];
      });
      box.querySelector('#qtype-total-n').textContent = totalN();
    };
    box.querySelectorAll('.qtype-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.t;
        const d = Number(btn.dataset.d);
        counts[t] = Math.max(0, Math.min(8, counts[t] + d));
        if (totalN() > 20) {
          counts[t] = Math.max(0, counts[t] - (totalN() - 20));
          toast('总题数最多 20 题', 'err');
        }
        refreshCounts();
      });
    });

    box.querySelector('#btn-config-back').addEventListener('click', () => {
      box.remove();
      page.querySelector('#mode-picker').style.display = '';
    });

    box.querySelector('#btn-recommend').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      showOverlay('看山正在分析你的掌握度与目标类型…');
      try {
        const rec = await api.quizRecommendConfig(stage.id);
        hideOverlay();
        Object.keys(counts).forEach((t) => {
          counts[t] = Number(rec.config?.[t]) || 0;
        });
        refreshCounts();
        box.querySelector('#quiz-strict').value = rec.strictness;
        box.querySelector('#recommend-reason').textContent = rec.reason || '';
        const slot = box.querySelector('#recommend-mode-slot');
        if (rec.mode && rec.mode !== 'questions') {
          const modeName = rec.mode === 'real' ? '以答代考（知乎真题）' : '自然聊天式';
          slot.innerHTML = `<div class="chip chip-green">💡 看山建议这个阶段更适合「${modeName}」考评</div> <button class="btn btn-outline btn-sm" id="btn-use-mode">切换到${modeName}</button>`;
          slot.querySelector('#btn-use-mode').addEventListener('click', () => modeStart(rec.mode));
        } else {
          slot.innerHTML = '<div class="chip chip-blue">推荐已应用到上方配置，直接开始即可</div>';
        }
      } catch (err) {
        hideOverlay();
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
      }
    });

    box.querySelector('#btn-start-config').addEventListener('click', () => {
      if (totalN() === 0) {
        toast('至少选择 1 道题', 'err');
        return;
      }
      modeStart('questions', { config: counts, strictness: box.querySelector('#quiz-strict').value });
    });
  }

  // 统一的测验启动入口
  async function modeStart(mode, extra = {}) {
    showOverlay(
      mode === 'real' ? '看山正在知乎挑真题…' : mode === 'chat' ? '看山测验官正在准备开场问题…' : '看山正在按配置出题…',
      mode === 'questions' ? '理论/实践判断 → 按题型命题' : '会参考你的历史错误经验'
    );
    try {
      const out = await api.quizStart(stage.id, mode, extra);
      hideOverlay();
      if (mode === 'chat') renderChatQuiz(out.quiz);
      else if (mode === 'questions') renderQuestionsQuiz(out.quiz);
      else if (out.status === 'empty') renderRealEmpty(out.message);
      else renderRealPick(out.quiz);
    } catch (err) {
      hideOverlay();
      toast(err.message, 'err');
    }
  }

  /* ---- 聊天式测验 ---- */
  function renderChatQuiz(quiz) {
    page.querySelector('#mode-picker').style.display = 'none';
    area.innerHTML = '';
    const box = el(`
      <div class="card chat-box chat-box--tall">
        <div class="chat-list" id="q-list"></div>
        <div class="chat-input">
          <textarea id="q-input" placeholder="回答 AI 的问题……（Enter 发送）"></textarea>
          <button class="btn btn-primary" id="q-send">发送</button>
        </div>
      </div>`);
    area.appendChild(box);

    const list = box.querySelector('#q-list');
    const input = box.querySelector('#q-input');
    const sendBtn = box.querySelector('#q-send');

    const add = (role, content) => {
      const isAI = role === 'assistant';
      list.appendChild(el(`
        <div class="msg ${isAI ? 'ai' : 'user'}">
          <div class="avatar">${isAI ? kanshan('idle', 34) : '🙂'}</div>
          <div class="msg-main">
            ${isAI ? '<div class="msg-name">看山</div>' : ''}
            <div class="bubble">${multiline(content)}</div>
          </div>
        </div>`));
      list.scrollTop = list.scrollHeight;
    };
    quiz.chat.forEach((m) => add(m.role, m.content));

    // 流式气泡：AI 提问逐字展示
    function addStreaming() {
      const msg = el(`
        <div class="msg ai" id="q-streaming">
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
        setText(t) {
          span.textContent = t;
          list.scrollTop = list.scrollHeight;
        },
        finalize(t) {
          cursor.remove();
          span.textContent = t;
          msg.removeAttribute('id');
          list.scrollTop = list.scrollHeight;
        }
      };
    }

    async function send() {
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      add('user', text);
      input.disabled = true;
      sendBtn.disabled = true;
      const bubble = addStreaming();
      try {
        await streamApi('/quiz/chat/stream', { stageId: stage.id, text }, (ev) => {
          if (ev.type === 'delta') {
            bubble.setText(ev.text);
          } else if (ev.type === 'done') {
            bubble.finalize(ev.reply);
            if (ev.done && ev.quiz?.result) {
              showResult(ev.quiz.result, true);
            } else {
              input.disabled = false;
              sendBtn.disabled = false;
              if (!isCoarse()) input.focus(); // 触屏不自动弹键盘，遮挡首屏
            }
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
    if (!isCoarse()) input.focus(); // 触屏不自动弹键盘
  }

  /* ---- 出题式测验（六题型 + 换题） ---- */
  let currentPaper = null;

  function renderQuestionsQuiz(quiz) {
    currentPaper = quiz;
    page.querySelector('#mode-picker').style.display = 'none';
    area.innerHTML = '';
    const box = el(`
      <div class="card">
        <h3>📝 共 ${quiz.questions.length} 题 · 完成后点击底部提交
          <span class="chip chip-amber">判分严格度：${esc(quiz.strictness || '适中')}</span>
          <button class="btn btn-outline btn-sm" id="btn-swap-all" style="margin-left:auto;" title="按原题型与知识点重出整卷">🔄 一键换题</button>
        </h3>
        ${quiz.questions.map((q, i) => qCard(q, i)).join('')}
        <div style="margin-top:18px;text-align:center;">
          <button class="btn btn-primary btn-lg" id="btn-submit-quiz">提交答卷 → AI 阅卷</button>
          <p style="color:var(--ink-3);font-size:12px;margin-top:8px;">提交后 AI 按知识点评分并自动回写掌握度（约 20~40 秒）</p>
        </div>
      </div>`);
    area.appendChild(box);

    // 单选/判断/多选 选中高亮
    box.querySelectorAll('.q-opt input').forEach((r) => {
      r.addEventListener('change', () => {
        r.closest('.q-card').querySelectorAll('.q-opt').forEach((o) => o.classList.remove('sel'));
        r.closest('.q-opt').classList.add('sel');
      });
    });

    // 一键换题：整卷重出
    box.querySelector('#btn-swap-all').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      showOverlay('看山正在换整卷…', '同题型同知识点，避开原题干');
      try {
        const out = await api.quizSwap(stage.id);
        hideOverlay();
        renderQuestionsQuiz(out.quiz);
        toast('整卷已换新', 'ok');
      } catch (err) {
        hideOverlay();
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });

    // 单题换题：只替换该题卡片，不影响已写内容
    box.querySelectorAll('.q-swap').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        btn.disabled = true;
        try {
          const out = await api.quizSwap(stage.id, btn.dataset.qid);
          const q = out.quiz.questions.find((x) => String(x.id) === btn.dataset.qid);
          const idx = currentPaper.questions.findIndex((x) => String(x.id) === btn.dataset.qid);
          if (q && idx >= 0) {
            currentPaper.questions[idx] = q;
            const old = box.querySelector(`.q-card[data-qid="${btn.dataset.qid}"]`);
            if (old) old.replaceWith(el(qCard(q, idx)));
            toast('已换新题', 'ok');
          }
        } catch (err) {
          toast(err.message, 'err');
        } finally {
          btn.disabled = false;
        }
      });
    });

    // 交卷
    box.querySelector('#btn-submit-quiz').addEventListener('click', async (e) => {
      const answers = [];
      box.querySelectorAll('.q-card').forEach((cardEl) => {
        const qid = cardEl.dataset.qid;
        const type = cardEl.dataset.type;
        if (type === 'choice' || type === 'judge') {
          const sel = cardEl.querySelector('input:checked');
          answers.push({ qid, answer: sel ? sel.value : '（未作答）' });
        } else if (type === 'multi') {
          const sel = [...cardEl.querySelectorAll('input:checked')].map((x) => x.value);
          answers.push({ qid, answer: sel.length ? sel.join('；') : '（未作答）' });
        } else {
          const inp = cardEl.querySelector('textarea, input.q-blank');
          answers.push({ qid, answer: inp && inp.value.trim() ? inp.value.trim() : '（未作答）' });
        }
      });
      if (answers.every((a) => a.answer === '（未作答）')) {
        toast('至少作答一道题再提交哦', 'err');
        return;
      }
      const btn = e.currentTarget;
      btn.disabled = true;
      showOverlay(`看山正在按「${quiz.strictness || '适中'}」标准阅卷…`, '按知识点打分并回写掌握度');
      try {
        const { quiz: graded } = await api.quizSubmit(stage.id, answers);
        hideOverlay();
        showResult(graded.result, false);
      } catch (err) {
        hideOverlay();
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });
  }

  // 单题卡片模板（换题时局部替换复用）
  function qCard(q, i) {
    let body = '';
    if (q.type === 'choice') {
      body = (q.options || [])
        .map((opt) => `<label class="q-opt"><input type="radio" name="q-${esc(q.id)}" value="${esc(opt)}" /> ${esc(opt)}</label>`)
        .join('');
    } else if (q.type === 'multi') {
      body = (q.options || [])
        .map((opt) => `<label class="q-opt"><input type="checkbox" name="q-${esc(q.id)}" value="${esc(opt)}" /> ${esc(opt)}</label>`)
        .join('');
    } else if (q.type === 'judge') {
      body = `
        <label class="q-opt"><input type="radio" name="q-${esc(q.id)}" value="正确" /> 正确</label>
        <label class="q-opt"><input type="radio" name="q-${esc(q.id)}" value="错误" /> 错误</label>`;
    } else if (q.type === 'blank') {
      body = `<input type="text" class="q-blank" placeholder="把答案填在这里（多空用｜分隔）" />`;
    } else if (q.type === 'answer') {
      body = `<textarea class="q-textarea" rows="8" placeholder="按要点完整作答，鼓励结合实际项目场景展开"></textarea>`;
    } else {
      body = `<textarea class="q-textarea" placeholder="写下你的答案（要点即可）"></textarea>`;
    }
    return `
      <div class="q-card" data-qid="${esc(q.id)}" data-type="${esc(q.type)}">
        <div class="q-title"><span class="q-no">Q${i + 1}.</span> ${esc(q.question)}
          <span class="chip chip-gray">${esc(q.topic)} · ${esc(q.difficulty)}</span>
          <span class="chip chip-gray">${TYPE_NAMES[q.type] || q.type}</span>
          <button class="q-swap btn-ghost btn-sm" data-qid="${esc(q.id)}" title="换一道同题型同知识点的题">🔄 换一题</button>
        </div>
        ${body}
      </div>`;
  }

  /* ---- 结果面板 ---- */
  function showResult(result, fromChat) {
    area.innerHTML = '';
    if (result.overall.score >= 80) {
      celebrate('看山为你运球庆祝！这次测验拿到 ' + result.overall.score + ' 分！');
    }
    const topicsWithMastery = result.topicScores.map((ts) => {
      const topic = stage.topics.find((t) => t.name === ts.topic) || stage.topics.find((t) => t.name.includes(ts.topic) || ts.topic.includes(t.name));
      return { ...ts, after: topic?.mastery ?? null };
    });
    const panel = el(`
      <div class="card">
        <div class="score-ring">
          <div>
            <div class="score-num mc-${masteryLevel(result.overall.score)}">${result.overall.score}<span style="font-size:18px;">分</span></div>
            <div style="color:var(--ink-3);font-size:12px;">综合得分</div>
          </div>
          <p style="flex:1;color:var(--ink-2);font-size:13.5px;">${multiline(result.overall.summary)}</p>
        </div>
        <h3 style="margin-top:16px;">📊 知识点得分与回写后的掌握度</h3>
        ${topicsWithMastery
          .map(
            (t) => `
          <div class="result-topic">
            <span class="name">${esc(t.topic)}</span>
            <span class="chip ${t.score >= 80 ? 'chip-green' : t.score >= 50 ? 'chip-amber' : 'chip-red'}">得分 ${t.score}</span>
            ${t.after !== null ? `<span class="chip chip-blue">掌握度已回写 ${t.after}%</span>` : ''}
            <span style="color:var(--ink-2);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.comment)}</span>
          </div>`
          )
          .join('')}
        ${result.unmatched?.length ? `<p style="color:var(--ink-3);font-size:12px;margin-top:8px;">注：${esc(result.unmatched.join('、'))} 未匹配到路径知识点，已忽略</p>` : ''}
        ${
          result.wrongPoints?.length
            ? `<h3 style="margin-top:16px;">📕 待沉淀的错误点</h3>
               ${result.wrongPoints.map((w) => `<div class="gap-item sev-高"><b>【${esc(w.topic)}】</b>${esc(w.mistake)}<div style="margin-top:4px;color:var(--ink-2);">💡 ${esc(w.lesson)}</div></div>`).join('')}`
            : ''
        }
        <div class="quiz-actions row">
          <a class="btn btn-primary" href="#/review/${stage.id}">🔁 去复盘（沉淀经验）</a>
          <a class="btn btn-ghost" href="#/stages">← 返回路径总览</a>
          <span class="chip chip-green" style="align-self:center;">✅ 掌握度已回写，可在路径页一键「动态调整」</span>
        </div>
      </div>`);
    area.appendChild(panel);
    area.scrollIntoView({ behavior: 'smooth' });
    refresh().catch(() => {});
  }

  /* ---- 以答代考（知乎真题） ---- */

  // 降级：没挑到合适的真题
  function renderRealEmpty(message) {
    area.innerHTML = '';
    const box = el(`
      <div class="card" style="text-align:center;padding:36px;">
        ${kanshan('sleep', 96)}
        <p style="color:var(--ink-2);margin:10px 0 16px;">${esc(message || '这次没挑到合适的真题')}</p>
        <button class="btn btn-outline" id="btn-real-back">换其他测验方式</button>
      </div>`);
    box.querySelector('#btn-real-back').addEventListener('click', () => {
      box.remove();
      page.querySelector('#mode-picker').style.display = '';
    });
    area.appendChild(box);
  }

  // 第一步：展示 AI 挑好的真题，让用户选一道
  function renderRealPick(quiz) {
    page.querySelector('#mode-picker').style.display = 'none';
    area.innerHTML = '';
    const box = el(`
      <div class="card">
        <h3>📮 看山为你挑的知乎真题
          <span class="chip chip-blue">以答代考</span>
        </h3>
        <p style="color:var(--ink-2);font-size:13px;margin-bottom:4px;">选一道你最有话说的题：在应用内写下回答草稿，AI 预审打分后，可一键去知乎发布。检索关键词：${esc((quiz.keywords || []).join(' / ') || '—')}</p>
        ${quiz.candidates
          .map(
            (q, i) => `
          <div class="real-q-card">
            <div class="real-q-head">
              <span class="zhihu-src zhihu">知乎问题</span>
              <b>${esc(q.title)}</b>
            </div>
            <div class="zhihu-meta">
              ${q.topic ? `<span class="chip chip-blue">${esc(q.topic)}</span>` : ''}
              ${q.votes ? `<span>👀 关注 ${q.votes}</span>` : ''}
              <a href="${esc(q.url)}" target="_blank" rel="noopener noreferrer">查看原题 ↗</a>
            </div>
            ${q.why ? `<div class="zhihu-summary">🎯 ${esc(q.why)}</div>` : ''}
            <button class="btn btn-primary btn-sm real-pick" data-index="${i}">就答这道题</button>
          </div>`
          )
          .join('')}
      </div>`);
    area.appendChild(box);
    box.querySelectorAll('.real-pick').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const { quiz: picked } = await api.quizRealPick(stage.id, Number(btn.dataset.index));
          renderRealAnswer(picked);
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
        }
      });
    });
  }

  // 第二步：作答草稿
  function renderRealAnswer(quiz) {
    const q = quiz.question;
    area.innerHTML = '';
    const box = el(`
      <div class="card">
        <h3>✍️ 你的回答草稿
          <span class="chip chip-amber">AI 预审后可发布</span>
        </h3>
        <div class="real-question-bar">
          <span class="zhihu-src zhihu">知乎问题</span>
          <b>${esc(q.title)}</b>
          <a href="${esc(q.url)}" target="_blank" rel="noopener noreferrer">查看原题 ↗</a>
        </div>
        <textarea id="real-answer" class="real-answer" placeholder="像写知乎回答一样写下你的理解：先给结论，再讲为什么，最好带上你自己的例子或踩过的坑……"></textarea>
        <div class="toolbar">
          <button class="btn btn-primary btn-lg" id="btn-real-grade">提交草稿 → 看山预审</button>
          <span style="color:var(--ink-3);font-size:12px;">对照社区回答按知识点评分，并按评审置信度回写掌握度（约 20~60 秒）</span>
        </div>
      </div>`);
    area.appendChild(box);
    box.querySelector('#btn-real-grade').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const answer = box.querySelector('#real-answer').value.trim();
      if (answer.length < 30) {
        toast('写满 30 字再提交预审吧', 'err');
        return;
      }
      btn.disabled = true;
      showOverlay('看山正在预审你的回答…', '对照这道题下的知乎回答评分；落在通过线边缘时会请知乎直答复核');
      try {
        const { quiz: graded } = await api.quizRealGrade(stage.id, answer);
        hideOverlay();
        showRealResult(graded);
      } catch (err) {
        hideOverlay();
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });
  }

  // 社区参考的状态文案：评分时是否对照了该问题下的知乎回答摘要，取不到时如实说明
  function communityLabel(community) {
    if (!community) return '';
    if (community.items.length) {
      return community.status === 'degraded'
        ? `参考了 ${community.items.length} 条知乎回答（缓存于 ${Math.max(1, Math.round(community.cachedAt / 3600000))} 小时前）`
        : `参考了 ${community.items.length} 条知乎回答`;
    }
    return {
      empty: '该问题下暂无可用的回答摘要，按通用标准预审',
      unavailable: '知乎回答摘要暂时取不到，按通用标准预审',
      unconfigured: '未配置知乎开放平台密钥，按通用标准预审',
      degraded: '知乎回答摘要暂时取不到，按通用标准预审'
    }[community.status] || '';
  }

  // 第三步：预审结果 + 去知乎发布
  function showRealResult(quiz) {
    const result = quiz.result;
    const q = quiz.question;
    const conf = result.confidence;
    const upd = result.masteryUpdate; // 掌握度回写记录（服务端返回：是否回写、前后值、权重）
    const second = result.secondJudge; // 第二裁判（知乎直答，仅边缘判分时调用）
    const community = quiz.community; // 该问题下的知乎回答摘要（评完才下发）
    if (result.overall.score >= 80) {
      celebrate('看山为你运球庆祝！这篇回答预审拿到 ' + result.overall.score + ' 分！');
    }
    area.innerHTML = '';
    const topicsWithMastery = result.topicScores.map((ts) => {
      const topic = stage.topics.find((t) => t.name === ts.topic) || stage.topics.find((t) => t.name.includes(ts.topic) || ts.topic.includes(t.name));
      const rec = upd?.topics?.find((t) => t.name === topic?.name);
      return { ...ts, before: rec?.before ?? null, after: rec?.after ?? topic?.mastery ?? null };
    });
    // 判定说明：非边缘不提示；边缘时看第二裁判——同侧落定 / 分歧维持边缘 / 第二裁判不可用
    function verdictChip() {
      if (!conf?.edge) return '';
      if (conf.verdict === 'pass' || conf.verdict === 'fail') {
        const pass = conf.verdict === 'pass';
        return `<div class="chip ${pass ? 'chip-green' : 'chip-red'}" style="margin-top:10px;">⚖️ 主评审处于 60 分通过线边缘，已请知乎直答做第二裁判（${second.score} 分）：双评审一致，判定${pass ? '通过' : '未通过'}（综合 ${conf.finalScore} 分）</div>`;
      }
      const text =
        second?.status === 'ok'
          ? `⚖️ 两位裁判意见分歧（主评审 ${conf.mean} ± ${Math.ceil(conf.ci ?? 0)}，知乎直答 ${second.score} 分），维持边缘判定；分歧已计入掌握度回写的不确定度，建议复盘或再写一篇`
          : `⚠️ 得分处于 60 分通过线边缘（评审噪声内）${second?.status === 'unavailable' ? '，第二裁判（知乎直答）暂不可用' : ''}，建议复盘或再写一篇`;
      return `<div class="chip chip-amber" style="margin-top:10px;">${esc(text)}</div>`;
    }
    const communityUsed = community?.items?.length > 0;
    const diff = result.communityDiff;
    const communityChip = community
      ? communityUsed
        ? `共 ${community.total} 条回答 · 展示前 ${Math.min(5, community.items.length)} 条摘要`
        : communityLabel(community)
      : '';
    const weights = [...new Set((upd?.topics || []).map((t) => t.weight))].map((w) => Math.round(w * 100) + '%').join(' / ');
    const panel = el(`
      <div class="card">
        <h3>📮 以答代考 · 预审结果</h3>
        <div class="real-question-bar">
          <span class="zhihu-src zhihu">知乎问题</span>
          <b>${esc(q.title)}</b>
          <a href="${esc(q.url)}" target="_blank" rel="noopener noreferrer">查看原题 ↗</a>
        </div>
        <div class="score-ring">
          <div>
            <div class="score-num mc-${masteryLevel(result.overall.score)}">${result.overall.score}<span style="font-size:18px;">分</span></div>
            <div style="color:var(--ink-3);font-size:12px;">预审得分${conf ? ` ± ${Math.ceil(conf.ci)} · ${conf.k} 次独立评审` : ''}${conf && conf.finalScore !== conf.mean ? ` · 融合第二裁判后综合 ${conf.finalScore} 分` : ''}</div>
            <div style="color:var(--ink-3);font-size:12px;">${esc(communityLabel(community))}</div>
          </div>
          <p style="flex:1;color:var(--ink-2);font-size:13.5px;">${multiline(result.overall.summary)}</p>
        </div>
        ${verdictChip()}
        ${conf && conf.reliable === false ? `<div class="chip chip-red" style="margin-top:6px;">本次评审波动较大（σ=${conf.sigma}），结果仅供参考</div>` : ''}
        ${result.strengths?.length
          ? `<h4 class="card-sec-title">✨ 这篇回答的亮点</h4>${result.strengths.map((s) => `<div class="gap-item sev-低">✅ ${esc(s)}</div>`).join('')}`
          : ''}
        ${second?.status === 'ok'
          ? `<h4 class="card-sec-title">⚖️ 第二裁判 · 知乎直答（${esc(second.model)}）
              <span class="chip ${second.score >= 60 ? 'chip-green' : 'chip-red'}">${second.score} 分</span>
            </h4>
            ${second.summary ? `<div class="zhihu-summary" style="margin-top:4px;">${multiline(second.summary)}</div>` : ''}
            ${second.increment ? `<div class="gap-item sev-中">💡 ${esc(second.increment)}</div>` : ''}`
          : ''}
        <h4 class="card-sec-title">📊 知识点得分${upd?.applied === false ? '（评审波动过大，本次不回写掌握度）' : '与回写后的掌握度'}</h4>
        ${topicsWithMastery
          .map(
            (t) => `
          <div class="result-topic">
            <span class="name">${esc(t.topic)}</span>
            <span class="chip ${t.score >= 80 ? 'chip-green' : t.score >= 50 ? 'chip-amber' : 'chip-red'}">得分 ${t.score}</span>
            ${upd?.applied !== false && t.after !== null ? `<span class="chip chip-blue">掌握度 ${t.before !== null ? `${t.before}% → ` : ''}${t.after}%</span>` : ''}
            <span style="color:var(--ink-2);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.comment)}</span>
          </div>`
          )
          .join('')}
        ${upd?.applied !== false && weights
          ? `<p style="color:var(--ink-3);font-size:12px;margin-top:6px;">掌握度按评审置信度加权回写（本次权重 ${weights}）：评审噪声越小、有效评审次数越多，这次得分对掌握度的影响越大。</p>`
          : ''}
        ${result.suggestions?.length
          ? `<h4 class="card-sec-title">🛠 发布前可以改进</h4>${result.suggestions.map((s) => `<div class="gap-item sev-中">💡 ${esc(s)}</div>`).join('')}`
          : ''}
        ${community
          ? `<h4 class="card-sec-title">📚 社区是怎么答的
              <span class="chip chip-gray">${esc(communityChip)}</span>
            </h4>
            ${communityUsed && diff?.increment ? `<div class="gap-item sev-低">✨ 你的增量：${esc(diff.increment)}</div>` : ''}
            ${communityUsed && diff?.covered?.length ? `<div class="gap-item sev-低">✅ 社区共识里你讲到了：${diff.covered.map((s) => esc(s)).join('；')}</div>` : ''}
            ${communityUsed && diff?.missing?.length ? `<div class="gap-item sev-中">⚠️ 社区常提、你还没讲到：${diff.missing.map((s) => esc(s)).join('；')}</div>` : ''}
            ${community.items
              .slice(0, 5)
              .map(
                (it, i) => `
            <div class="real-q-card">
              <div class="zhihu-summary" style="font-size:13px;">${i + 1}. ${esc(it.summary)}</div>
              <div class="zhihu-meta" style="margin:6px 0 0;"><a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">查看这条回答 ↗</a></div>
            </div>`
              )
              .join('')}
            ${community.total > 5 ? `<p style="color:var(--ink-3);font-size:12px;margin-top:6px;">这道问题下共有 ${community.total} 条回答，以上为前 ${Math.min(5, community.items.length)} 条的摘要；完整讨论请看原题。</p>` : ''}`
          : ''}
        <div class="quiz-actions row">
          <a class="btn btn-primary" href="${esc(q.url)}" target="_blank" rel="noopener noreferrer">${result.publishReady ? '🚀 去知乎发布这篇回答' : '📮 带着建议去知乎完善并回答'}</a>
          <a class="btn btn-outline" href="#/review/${stage.id}">🔁 去复盘（沉淀经验）</a>
          <a class="btn btn-ghost" href="#/stages">← 返回路径</a>
        </div>
        <p style="color:var(--ink-3);font-size:12px;margin-top:8px;">发布后欢迎回来复盘；这篇回答就是你这条学习路径的真实产出。</p>
      </div>`);
    area.appendChild(panel);
    area.scrollIntoView({ behavior: 'smooth' });
    refresh().catch(() => {});
  }

  // 恢复进行中的测验
  if (activeQuiz) {
    if (activeQuiz.mode === 'chat') renderChatQuiz(activeQuiz);
    else if (activeQuiz.mode === 'real') {
      if (activeQuiz.result) showRealResult(activeQuiz);
      else if (activeQuiz.question) renderRealAnswer(activeQuiz);
      else renderRealPick(activeQuiz);
    } else renderQuestionsQuiz(activeQuiz);
  }

  main.appendChild(page);
}
