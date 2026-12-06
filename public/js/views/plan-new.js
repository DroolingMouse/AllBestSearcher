// 新建计划 · Step-By-Step 引导式向导（类似手机系统激活）：目标 →（澄清兜底）→ 现状 → 节奏 → 出发
// Step 1 提交时过 GCS 门控：方向过模糊 → 就地插入 Clarify 澄清阶段（LLM 逐轮细化 + 知乎授权前置）
// 向导草稿落 sessionStorage：知乎授权跳转/页面刷新均不丢，回跳后恢复到澄清阶段
import { api, setActivePlanId } from '../api.js';
import { el, esc, toast, kanshan, showOverlay, hideOverlay } from '../ui.js';
import { mountClarifyRounds } from './clarify.js';

const STEPS = [
  { key: 'goal', label: '目标' },
  { key: 'level', label: '现状' },
  { key: 'pace', label: '节奏' },
  { key: 'launch', label: '出发' }
];

const HOUR_OPTIONS = [0.5, 1, 1.5, 2, 3, 4];
const WEEK_OPTIONS = [1, 2, 3, 4, 6, 8];
const GOAL_EXAMPLES = [
  '四周入门 Python 数据分析，能独立做销售数据的清洗和可视化',
  '学会 SolidWorks 工程建模，能独立完成零件建模',
  '四周做出自己的个人主页'
];
const LEVEL_QUICK = [
  { icon: '🌱', label: '零基础', text: '完全零基础，没系统学过这个领域' },
  { icon: '🌿', label: '学过一点', text: '零散接触过一些，但没有系统学过' },
  { icon: '🌳', label: '有一定基础', text: '有相关基础，想进阶补齐短板' }
];

// 学时预算提示（与服务端 P1-4 三档口径一致：<8h / 8~20h / ≥20h）
function budgetTierText(hours) {
  const budget = Math.round(Number(hours) * 7);
  if (budget < 8) return `总预算约 ${budget} 小时：小预算档，路径会收敛到 1~2 个阶段`;
  if (budget < 20) return `总预算约 ${budget} 小时：路径约 2~3 个阶段`;
  return `总预算约 ${budget} 小时：可支撑 3~6 个阶段的完整路径`;
}

const DRAFT_KEY = 'plan_wizard_draft';
const SEED_KEY = 'plan_new_seed';

export function renderPlanNew(navigate) {
  const main = document.getElementById('main');

  // 草稿恢复：知乎授权跳转/页面刷新后回到原状态（授权门/澄清轮次/已填字段）
  let state = { step: 0, phase: 'goal', goal: '', goalConfirmed: false, levelDesc: '', dailyHours: 2, totalWeeks: 4 };
  let restored = false;
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (Date.now() - (d.ts || 0) < 60 * 60 * 1000 && d.goal) {
        state = { ...state, ...d };
        restored = true;
      }
    }
  } catch {
    /* 草稿损坏按新开始 */
  }
  // 显式确认的目标（独立 Clarify 页 / 热榜选方向）优先于旧草稿：
  // 草稿可能是很久前放弃的半程状态，用户刚刚明确选了方向，不该被旧草稿劫持
  try {
    const seed = sessionStorage.getItem(SEED_KEY);
    if (seed) {
      state.goal = seed;
      state.goalConfirmed = true;
      state.step = 1;
      state.phase = 'goal'; // 旧草稿可能停在 clarify 阶段，显式重置
      restored = false;
      sessionStorage.removeItem(DRAFT_KEY);
    }
    if (seed) sessionStorage.removeItem(SEED_KEY);
  } catch {
    /* 忽略 */
  }

  function saveDraft() {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...state, ts: Date.now() }));
    } catch {
      /* 忽略 */
    }
  }
  function clearDraft() {
    sessionStorage.removeItem(DRAFT_KEY);
  }

  main.innerHTML = '';
  const page = el(`
    <div class="page-narrow">
      <div class="wizard">
        <div class="page-head" style="margin-bottom:4px;">
          <h1>🚀 新建学习计划
            <span class="page-actions"><a class="btn btn-outline btn-sm" href="#/home">← 返回我的计划</a></span>
          </h1>
          <p class="page-sub">确认目标、现状和可用时间，再进入微诊断。</p>
        </div>

        <div class="wizard-progress" aria-hidden="true">
          ${STEPS.map(() => '<div class="seg"><i></i></div>').join('')}
        </div>
        <div class="wizard-steps-label">
          ${STEPS.map((s, i) => `<span class="ws-label" data-step="${i}">${i + 1} ${s.label}</span>`).join('')}
        </div>

        <div class="card wizard-card">
          <div class="wizard-kanshan">
            ${kanshan('idle', 62)}
            <div class="say" id="wiz-say"></div>
          </div>
          <div id="wiz-band" style="display:none;margin:-6px 0 10px;"></div>
          <h2 class="wizard-q" id="wiz-question" tabindex="-1"></h2>
          <div id="wizard-body"></div>
          <div class="wizard-foot">
            <button class="btn btn-outline" id="wiz-prev">← 上一步</button>
            <button class="btn btn-primary btn-lg" id="wiz-next">下一步 →</button>
          </div>
        </div>
      </div>
    </div>`);

  const body = page.querySelector('#wizard-body');
  const questionEl = page.querySelector('#wiz-question');
  const sayEl = page.querySelector('#wiz-say');
  const bandEl = page.querySelector('#wiz-band');
  const prevBtn = page.querySelector('#wiz-prev');
  const nextBtn = page.querySelector('#wiz-next');

  function bindChips(slot, current, onPick) {
    slot.querySelectorAll('.wizard-chip').forEach((chip) => {
      chip.classList.toggle('on', String(chip.dataset.value) === String(current));
      chip.onclick = () => {
        slot.querySelectorAll('.wizard-chip').forEach((c) => c.classList.toggle('on', c === chip));
        onPick(chip.dataset.value);
      };
    });
  }

  /* ---- 各步渲染 ---- */
  const renderers = [
    // Step 1 目标
    () => {
      state.phase = 'goal';
      questionEl.textContent = '第 1 步 · 你想学会什么？';
      sayEl.textContent = '越具体越好——具体的目标能让后面的路径排得更准；一时想不清楚，先抄一个例子，或者点下方「先澄清方向」让看山陪你聊出来。';
      body.innerHTML = `
        <textarea aria-labelledby="wiz-question" id="wz-goal" class="wiz-textarea" maxlength="300"
          placeholder="我想学会……">${esc(state.goal)}</textarea>
        <div style="margin-top:10px;color:var(--ink-3);font-size:12px;">没想法？点一个起个头，或者 <a href="javascript:void(0)" id="wz-to-clarify">先澄清方向 →</a></div>
        <div class="wizard-example" style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
          ${GOAL_EXAMPLES.map((g, i) => `<a href="javascript:void(0)" data-ex="${i}">· ${esc(g)}</a>`).join('')}
        </div>`;
      const ta = body.querySelector('#wz-goal');
      ta.addEventListener('input', () => {
        state.goal = ta.value.trim();
        ta.style.borderColor = state.goal.length >= 4 ? 'var(--green)' : '';
        saveDraft();
      });
      body.querySelectorAll('[data-ex]').forEach((a) => {
        a.addEventListener('click', () => {
          state.goal = GOAL_EXAMPLES[Number(a.dataset.ex)];
          ta.value = state.goal;
          ta.style.borderColor = 'var(--green)';
          saveDraft();
        });
      });
      body.querySelector('#wz-to-clarify').addEventListener('click', () => enterClarify());
      if (state.goalConfirmed) {
        bandEl.style.display = '';
        bandEl.innerHTML = '<span class="chip chip-green">✅ 目标已通过方向澄清确认</span>';
      }
    },
    // Step 2 现状
    () => {
      state.phase = 'level';
      questionEl.textContent = '第 2 步 · 你现在在什么水平？';
      sayEl.textContent = '随便用自己的话说说——诊断阶段的自然聊天还会帮你做更准确的微判断。';
      body.innerHTML = `
        <div class="wizard-chips" id="wz-level-chips">
          ${LEVEL_QUICK.map((q) => `<button class="wizard-chip" data-v="${esc(q.text)}">${q.icon} ${q.label}</button>`).join('')}
        </div>
        <textarea aria-labelledby="wiz-question" id="wz-level" class="wiz-textarea" maxlength="300" style="margin-top:12px;"
          placeholder="比如：会一点 Excel，完全没写过代码……">${esc(state.levelDesc)}</textarea>`;
      const ta = body.querySelector('#wz-level');
      ta.addEventListener('input', () => {
        state.levelDesc = ta.value.trim();
        saveDraft();
      });
      body.querySelectorAll('#wz-level-chips .wizard-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          ta.value = chip.dataset.v;
          state.levelDesc = chip.dataset.v;
          ta.style.borderColor = 'var(--green)';
          saveDraft();
        });
      });
    },
    // Step 3 节奏
    () => {
      state.phase = 'pace';
      questionEl.textContent = '第 3 步 · 每天能投入多少时间？计划学几周？';
      sayEl.textContent = '预算决定路径的形状：小预算会收敛成少而精的短路径，不用担心被大摊子劝退。';
      body.innerHTML = `
        <div style="margin-bottom:14px;">
          <div style="color:var(--ink-2);font-size:13px;margin-bottom:8px;">每天可投入</div>
          <div class="wizard-chips" id="wz-hours">
            ${HOUR_OPTIONS.map((h) => `<button class="wizard-chip" data-value="${h}">${h} 小时</button>`).join('')}
          </div>
        </div>
        <div>
          <div style="color:var(--ink-2);font-size:13px;margin-bottom:8px;">期望周期</div>
          <div class="wizard-chips" id="wz-weeks">
            ${WEEK_OPTIONS.map((w) => `<button class="wizard-chip" data-value="${w}">${w} 周</button>`).join('')}
          </div>
        </div>
        <div class="wiz-budget" id="wz-budget"></div>`;
      const refreshBudget = () => {
        body.querySelector('#wz-budget').textContent = budgetTierText(state.dailyHours * state.totalWeeks);
      };
      bindChips(body.querySelector('#wz-hours'), state.dailyHours, (v) => {
        state.dailyHours = Number(v);
        refreshBudget();
        saveDraft();
      });
      bindChips(body.querySelector('#wz-weeks'), state.totalWeeks, (v) => {
        state.totalWeeks = Number(v);
        refreshBudget();
        saveDraft();
      });
      refreshBudget();
    },
    // Step 4 出发
    () => {
      state.phase = 'launch';
      questionEl.textContent = '第 4 步 · 确认一下，准备出发！';
      sayEl.textContent = '接下来看山会和你自然聊天几句，摸清你的水平，然后排出专属路径。';
      body.innerHTML = `
        <div class="wiz-summary">
          <div class="row"><span class="k">🎯 目标</span><span class="v">${esc(state.goal)}</span></div>
          <div class="row"><span class="k">🌱 现状</span><span class="v">${esc(state.levelDesc || '未填写（诊断聊天里再聊）')}</span></div>
          <div class="row"><span class="k">⏱️ 节奏</span><span class="v">每天 ${state.dailyHours} 小时 · 共 ${state.totalWeeks} 周 · 预算约 ${Math.round(state.dailyHours * state.totalWeeks * 7)} 小时</span></div>
        </div>
        <p style="color:var(--ink-3);font-size:12px;margin-top:10px;">
          进入后即创建计划，之后随时可以在「阶段详情」里自主调整路径。
        </p>`;
    }
  ];

  function paintProgress() {
    page.querySelectorAll('.wizard-progress .seg > i').forEach((bar, i) => {
      bar.style.width = i < state.step ? '100%' : i === state.step ? '18%' : '0';
      bar.classList.toggle('pulse', state.phase === 'clarify' && i === 0);
    });
    page.querySelectorAll('.ws-label').forEach((l, i) => {
      l.classList.toggle('on', i === state.step);
      if (i === state.step) l.setAttribute('aria-current', 'step');
      else l.removeAttribute('aria-current');
    });
    // 澄清阶段徽标
    if (state.phase === 'clarify') {
      bandEl.style.display = '';
      bandEl.innerHTML = '<span class="chip chip-blue">🧭 方向澄清中——聊清楚再继续</span>';
    } else if (!state.goalConfirmed) {
      bandEl.style.display = 'none';
    }
  }

  function renderStep() {
    const focusAfterRender = page.contains(document.activeElement);
    if (state.phase === 'clarify') {
      renderClarifyPhase();
      if (focusAfterRender) questionEl.focus();
      return;
    }
    // 非澄清阶段：还原向导常规宽度（澄清阶段临时加宽为双栏）
    page.querySelector('.wizard')?.classList.remove('clarify-wide');
    page.classList.remove('clarify-page');
    renderers[state.step]();
    paintProgress();
    prevBtn.style.visibility = state.step === 0 ? 'hidden' : 'visible';
    if (focusAfterRender) questionEl.focus();
    nextBtn.textContent = state.step === STEPS.length - 1 ? '🚀 开始 → AI 澄清与微诊断' : '下一步 →';
    nextBtn.style.visibility = 'visible';
  }

  /* ---- Clarify 澄清阶段（向导内嵌兜底，桌面双栏：左聊天右候选，两栏定高滚动）---- */
  function renderClarifyPhase() {
    questionEl.textContent = '和看山确认学习方向';
    sayEl.textContent = '可以补充自己的想法，也可以选择候选方向继续。';
    // 澄清期间临时加宽向导卡片，容纳双栏（page 根元素即 .page-sm，离开澄清阶段时在 renderStep 还原）
    page.querySelector('.wizard')?.classList.add('clarify-wide');
    page.classList.add('clarify-page');
    body.innerHTML = `
      <div class="clarify-layout">
        <div class="card chat-box">
          <div class="chat-list" id="wz-clfy-chat"></div>
          <div class="chat-input">
            <textarea aria-label="补充你的学习方向" id="wz-clfy-input" placeholder="随便说说你的感觉……（Enter 发送）"></textarea>
            <button class="btn btn-primary" id="wz-clfy-send">发送</button>
          </div>
        </div>
        <div class="card clarify-side">
          <div class="clarify-side-head"><span>🧭 候选方向</span><span class="hint">标 🎯 可直接定为目标</span></div>
          <div class="clarify-side-body" id="wz-clfy-extra"></div>
        </div>
      </div>`;
    prevBtn.style.visibility = 'visible';
    nextBtn.style.visibility = 'hidden';
    paintProgress();
    const chat = body.querySelector('#wz-clfy-chat');
    chat.appendChild(el(`<div class="msg ai"><div class="avatar">${kanshan('idle', 34)}</div><div class="msg-main"><div class="msg-name">看山</div><div class="bubble">右边的候选方向会从我们的对话里一层层长出来，也可以直接打字告诉我你的感觉。</div></div></div>`));
    mountClarifyRounds(body.querySelector('#wz-clfy-extra'), {
      returnTo: 'new-plan',
      onBubble: (html) => {
        chat.appendChild(el(`<div class="msg ai"><div class="avatar">${kanshan('idle', 34)}</div><div class="msg-main"><div class="msg-name">看山</div><div class="bubble">${html}</div></div></div>`));
        chat.scrollTop = chat.scrollHeight;
      },
      onRound: () => paintProgress(),
      onConfirm: (goal) => {
        // 候选目标已确认：更新向导状态并进入 Step 2
        state.goal = goal;
        state.goalConfirmed = true;
        state.phase = 'goal';
        state.step = 1;
        clearDraft();
        toast('方向已确认，继续完成计划', 'ok');
        renderStep();
      },
      input: body.querySelector('#wz-clfy-input'),
      sendBtn: body.querySelector('#wz-clfy-send')
    });
  }

  async function enterClarify() {
    state.phase = 'clarify';
    saveDraft();
    // 澄清会话已在 Step 1 门控时由服务端初始化（POST /plans/gate）
    renderStep();
  }

  function validate() {
    if (state.step === 0 && state.goal.length < 4) {
      toast('目标至少写 4 个字，让看山知道你想学什么', 'err');
      return false;
    }
    return true;
  }

  prevBtn.addEventListener('click', () => {
    if (state.phase === 'clarify') {
      // 从澄清阶段回到目标输入
      state.phase = 'goal';
      saveDraft();
      renderStep();
      return;
    }
    if (state.step > 0) {
      state.step -= 1;
      renderStep();
    }
  });

  nextBtn.addEventListener('click', async (e) => {
    if (state.phase === 'clarify') return; // 澄清阶段由其内部按钮驱动
    if (!validate()) return;
    if (state.step < STEPS.length - 1) {
      if (state.step === 0 && !state.goalConfirmed) {
        // GCS 门控：方向过模糊 → 就地进入 Clarify 澄清阶段
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '看山正在判断你的方向…';
        try {
          const g = await api.plansGate(state.goal);
          btn.disabled = false;
          btn.textContent = '下一步 →';
          if (g.band === 'clarify') {
            toast('方向有点模糊——和看山聊几句把它聊清楚', 'ok');
            await enterClarify();
            return;
          }
          // 内容合规门：禁建类目（医疗/金融/学前教育）就地拦截，停留在 Step1
          if (g.band === 'blocked') {
            toast(g.message || '这个方向暂不支持建档', 'err');
            return;
          }
          if (g.band === 'mixed') {
            toast('目标偏向大类——诊断中看山会给你挂子方向帮你聚焦', 'ok');
          }
          state.step = 1;
          saveDraft();
          renderStep();
          return;
        } catch (err) {
          btn.disabled = false;
          btn.textContent = '下一步 →';
          toast(err.message, 'err');
          return;
        }
      }
      state.step += 1;
      saveDraft();
      renderStep();
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    showOverlay('看山正在准备和你聊天…', '几秒钟就好');
    try {
      const out = await api.createPlan({
        goal: state.goal,
        levelDesc: state.levelDesc,
        dailyHours: state.dailyHours,
        totalWeeks: state.totalWeeks
      });
      // 权威门控仍判模糊（理论上澄清后极少发生）→ 重新进入澄清阶段（会话轮数延续，不静默放行）
      if (out.band === 'clarify') {
        hideOverlay();
        toast('方向还要再聊几句——继续澄清', 'ok');
        await enterClarify();
        return;
      }
      // 权威合规门兜底（seed 路径跳过 Step1 门控时在这里接住）
      if (out.band === 'blocked') {
        hideOverlay();
        toast(out.message || '这个方向暂不支持建档', 'err');
        return;
      }
      setActivePlanId(out.session.id);
      clearDraft();
      toast('计划已创建', 'ok');
      navigate('#/diagnosis');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      hideOverlay();
      btn.disabled = false;
      btn.textContent = '🚀 开始 → AI 澄清与微诊断';
      if (state.phase === 'clarify') renderClarifyPhase(); // 重进澄清后隐藏下一步按钮
    }
  });

  renderStep();
  saveDraft();
  main.appendChild(page);
}
