// 首页：我的计划列表（多计划管理）+ 新建学习计划
import { api, getActivePlanId, setActivePlanId } from '../api.js';
import { el, esc, showOverlay, hideOverlay, toast } from '../ui.js';

const STATUS_CHIP = {
  diagnosing: ['chip-amber', '诊断中'],
  diagnosed: ['chip-blue', '待规划'],
  planned: ['chip-green', '已生成路径']
};

export function renderHome(session, plans, navigate, refresh) {
  const main = document.getElementById('main');

  main.innerHTML = '';
  const page = el(`
    <div class="stack home-page">
      <div class="page-head">
        <h1>🗂️ 我的计划
          <span class="chip chip-gray">${plans.length} 个</span>
        </h1>
      </div>
      <div class="home-layout">
        <div id="current-plan"></div>
        <section class="card home-create" aria-labelledby="create-plan-heading">
          <h2 id="create-plan-heading">新建学习计划</h2>
          <div class="home-entries">
            <button class="btn btn-primary btn-lg" id="btn-wizard">🧭 引导式新建</button>
            <div class="home-alternatives">
              <button class="btn btn-outline" id="btn-clarify">对话找方向</button>
              <button class="btn btn-outline" id="btn-explore" aria-controls="mode-explore" aria-expanded="false">热榜找方向</button>
              <button class="btn btn-outline" id="btn-direct" aria-controls="direct-form" aria-expanded="false">直接填写</button>
            </div>
          </div>
          <div id="direct-form" hidden>
            <div class="field">
              <label for="f-goal">学习目标</label>
              <div class="hint" id="f-goal-hint">例如「学会 Python 数据分析，能独立清洗并可视化销售数据」。</div>
              <textarea id="f-goal" aria-describedby="f-goal-hint" placeholder="我想学会……"></textarea>
            </div>
            <div class="field">
              <label for="f-level">当前水平（自述）</label>
              <textarea id="f-level" placeholder="比如：会一点 Excel，完全没写过代码……"></textarea>
            </div>
            <div class="field-row">
              <div class="field">
                <label for="f-hours">每天可投入（小时）</label>
                <input type="number" id="f-hours" min="0.5" max="12" step="0.5" value="2" />
              </div>
              <div class="field">
                <label for="f-weeks">期望周期（周）</label>
                <input type="number" id="f-weeks" min="1" max="52" step="1" value="4" />
              </div>
            </div>
            <button class="btn btn-primary btn-lg btn-block" id="btn-start">开始 → AI 澄清与微诊断</button>
          </div>
          <div id="mode-explore" hidden>
            <div class="field">
              <label for="f-direction">你的模糊方向</label>
              <div class="hint" id="f-direction-hint">例如「想学点编程」或「对做视频感兴趣」。</div>
              <input type="text" id="f-direction" aria-describedby="f-direction-hint" placeholder="我大概想往……这个方向试试" />
            </div>
            <button class="btn btn-primary btn-lg btn-block" id="btn-inspire">从知乎热榜找方向</button>
            <div id="inspire-slot" role="status"></div>
          </div>
        </section>
        <section id="plan-list" aria-label="其他计划" hidden></section>
      </div>
    </div>`);

  /* ---- 计划列表 ---- */
  const listSlot = page.querySelector('#plan-list');
  const currentSlot = page.querySelector('#current-plan');
  const activePlan = plans.find((plan) => plan.id === getActivePlanId()) || plans[0];
  const otherPlans = plans.filter((plan) => plan !== activePlan);
  currentSlot.hidden = !activePlan;
  listSlot.hidden = !otherPlans.length;

  function planCard(p, isActive) {
    const [cls, label] = STATUS_CHIP[p.status] || STATUS_CHIP.planned;
    const goal = p.goalText || '';
    return `
        <div class="card plan-item ${isActive ? 'plan-active' : ''}" data-id="${esc(p.id)}">
          <div class="plan-info">
            <div class="t">${esc(p.title)} ${isActive ? '<span class="chip chip-blue">当前</span>' : ''}</div>
            <div class="d">
              <span class="chip ${cls}">${label}</span>
              目标：${esc(goal.slice(0, 40))}${goal.length > 40 ? '…' : ''}
              · ${esc((p.updatedAt || '').slice(0, 10))} 更新
            </div>
          </div>
          <div class="plan-actions">
            <button class="btn ${isActive ? 'btn-primary' : 'btn-outline'} btn-sm act-open">${p.status === 'planned' ? '查看路径' : '继续'}</button>
            <button class="btn btn-ghost btn-sm act-del">删除</button>
          </div>
        </div>`;
  }
  if (activePlan) currentSlot.innerHTML = planCard(activePlan, true);
  if (otherPlans.length) {
    listSlot.innerHTML = `<h2>其他计划</h2>${otherPlans.map((p) => planCard(p, false)).join('')}`;
  }

  page.querySelectorAll('.plan-item').forEach((cardEl) => {
    const id = cardEl.dataset.id;
    cardEl.querySelector('.act-open').addEventListener('click', () => {
      setActivePlanId(id);
      const plan = plans.find((x) => x.id === id);
      toast(`已切换到「${plan?.title || '计划'}」`, 'ok');
      navigate(plan?.status === 'planned' ? '#/plan' : '#/diagnosis');
    });
    cardEl.querySelector('.act-del').addEventListener('click', async () => {
      if (!window.confirm('确定删除该计划吗？其学习数据（笔记/测验/经验）将一并删除。')) return;
      try {
        await api.deletePlan(id);
        if (getActivePlanId() === id) setActivePlanId('');
        toast('计划已删除', 'ok');
        await refresh();
        navigate('#/home');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });

  const explore = page.querySelector('#mode-explore');
  const direct = page.querySelector('#direct-form');
  const exploreButton = page.querySelector('#btn-explore');
  const directButton = page.querySelector('#btn-direct');
  function showEntry(target) {
    const open = target.hidden;
    explore.hidden = target !== explore || !open;
    direct.hidden = target !== direct || !open;
    exploreButton.setAttribute('aria-expanded', String(!explore.hidden));
    directButton.setAttribute('aria-expanded', String(!direct.hidden));
    if (open) target.querySelector('input, textarea')?.focus();
  }
  exploreButton.addEventListener('click', () => showEntry(explore));
  directButton.addEventListener('click', () => showEntry(direct));

  page.querySelector('#btn-inspire').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const direction = page.querySelector('#f-direction').value.trim();
    if (!direction) {
      toast('先输入你的模糊方向，哪怕只是一句话', 'err');
      return;
    }
    btn.disabled = true;
    const slot = page.querySelector('#inspire-slot');
    slot.innerHTML = '<div class="chart-empty" style="padding:20px 0;">🔥 看山正在热榜和站内搜索里翻找方向…（约 10~20 秒）</div>';
    try {
      const out = await api.inspire(direction);
      if (out.status !== 'ok' || !out.items?.length) {
        slot.innerHTML = `<div class="chart-empty" style="padding:20px 0;">${esc(out.message || '没找到合适方向，换个说法再试试')}</div>`;
        return;
      }
      slot.innerHTML = out.items
        .map(
          (it, i) => `
        <div class="inspire-card">
          <div class="zhihu-item-head">
            <span class="zhihu-src ${it.source === 'hot' ? 'global' : 'zhihu'}">${it.source === 'hot' ? '热榜' : '知乎'}</span>
            <b>${esc(it.title)}</b>
          </div>
          ${it.why ? `<div class="zhihu-summary">💡 ${esc(it.why)}</div>` : ''}
          ${it.goal ? `<div class="inspire-goal">🎯 建议目标：${esc(it.goal)}</div>` : ''}
          <button class="btn btn-primary btn-sm inspire-use" data-i="${i}">✅ 用这个方向建计划</button>
        </div>`
        )
        .join('');
      slot.querySelectorAll('.inspire-use').forEach((useBtn) => {
        useBtn.addEventListener('click', () => {
          const it = out.items[Number(useBtn.dataset.i)];
          const goal = String(it.goal || '').trim();
          if (goal) {
            // 有建议目标：视为已确认方向，直接进向导 Step 2（最终提交时服务端仍会权威重门控）
            // 旧向导草稿先清掉，避免恢复逻辑用废弃草稿覆盖刚选的方向
            sessionStorage.removeItem('plan_wizard_draft');
            sessionStorage.setItem('plan_new_seed', goal);
            toast('方向已选好，继续把计划建起来', 'ok');
          } else {
            // 只有热榜标题：作为草稿目标进向导 Step 1，「下一步」时走 GCS 门控把关
            sessionStorage.setItem('plan_wizard_draft', JSON.stringify({
              goal: String(it.title || '').trim(), levelDesc: '', dailyHours: 2, totalWeeks: 4,
              step: 0, phase: 'goal', goalConfirmed: false, ts: Date.now()
            }));
            toast('方向已带入向导，确认目标后继续', 'ok');
          }
          navigate('#/new-plan');
        });
      });
    } catch (err) {
      slot.innerHTML = `<div class="chart-empty" style="padding:20px 0;">${esc(err.message)}</div>`;
    } finally {
      btn.disabled = false;
    }
  });

  /* ---- 新建计划 ---- */
  page.querySelector('#btn-wizard').addEventListener('click', () => navigate('#/new-plan'));
  page.querySelector('#btn-clarify').addEventListener('click', () => navigate('#/clarify'));
  page.querySelector('#btn-start').addEventListener('click', async (e) => {
    const goal = page.querySelector('#f-goal').value.trim();
    const levelDesc = page.querySelector('#f-level').value.trim();
    // 钳制边界与服务端 POST /plans 一致：手输越界值（如每天 36 小时）就地纠正
    const dailyHours = clampNum(page.querySelector('#f-hours').value, 0.5, 12, 2);
    const totalWeeks = Math.round(clampNum(page.querySelector('#f-weeks').value, 1, 52, 4));
    if (!goal) {
      toast('请先填写学习目标', 'err');
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    showOverlay('看山正在准备和你聊天…', '几秒钟就好');
    try {
      // GCS 门控：方向过模糊 → 转入向导内嵌澄清（不建计划）
      const g = await api.plansGate(goal);
      if (g.band === 'clarify') {
        sessionStorage.setItem('plan_wizard_draft', JSON.stringify({
          goal, levelDesc, dailyHours, totalWeeks, step: 0, phase: 'clarify', goalConfirmed: false, ts: Date.now()
        }));
        hideOverlay();
        btn.disabled = false;
        navigate('#/new-plan');
        return;
      }
      // 内容合规门：禁建类目（医疗/金融/学前教育）就地拦截
      if (g.band === 'blocked') {
        hideOverlay();
        toast(g.message || '这个方向暂不支持建档', 'err');
        return;
      }
      const out = await api.createPlan({ goal, levelDesc, dailyHours, totalWeeks });
      if (out.band === 'blocked') {
        hideOverlay();
        toast(out.message || '这个方向暂不支持建档', 'err');
        return;
      }
      setActivePlanId(out.session.id);
      toast('计划已创建', 'ok');
      navigate('#/diagnosis');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      hideOverlay();
      btn.disabled = false;
    }
  });

  // 数字输入失焦即时钳制：HTML min/max 拦不住手输，越界值（如每天 36 小时）当场纠正，所见即所得
  const clampNum = (raw, min, max, fallback) => {
    if (raw === '' || raw == null) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  const bindClampInput = (selector, min, max) => {
    const input = page.querySelector(selector);
    if (!input) return;
    input.addEventListener('change', () => {
      if (input.value === '') return;
      input.value = clampNum(input.value, min, max, input.value);
    });
  };
  bindClampInput('#f-hours', 0.5, 12);
  bindClampInput('#f-weeks', 1, 52);

  main.appendChild(page);
}
