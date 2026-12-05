// 首页：我的计划列表（多计划管理）+ 新建学习计划
import { api, getActivePlanId, setActivePlanId } from '../api.js';
import { el, esc, showOverlay, hideOverlay, toast, stageStatusChip, kanshan } from '../ui.js';

const STATUS_CHIP = {
  diagnosing: ['chip-amber', '诊断中'],
  diagnosed: ['chip-blue', '待规划'],
  planned: ['chip-green', '已生成路径']
};

export function renderHome(session, plans, navigate, refresh) {
  const main = document.getElementById('main');

  main.innerHTML = '';
  const page = el(`
    <div class="stack">
      <div class="page-head">
        <h1>🗂️ 我的计划
          <span class="chip chip-gray">${plans.length} 个</span>
        </h1>
        <p class="page-sub">每个账号可同时进行多条学习路径；点击卡片切换当前计划，数据互相独立。</p>
      </div>
      <div id="plan-list"></div>

      <div class="card">
        <h3>📝 新建学习计划</h3>
        <!-- 移动端专属入口宫格（美团式）：桌面端 display:none 保持原样；窄屏替代下方 tabs+按钮 -->
        <div class="home-entries">
          <button class="home-entry" id="btn-wizard-m"><span class="e-ico">🧭</span><span class="e-tx">引导式新建</span><span class="e-sub">推荐 · 分步点选</span></button>
          <button class="home-entry" id="btn-clarify-m"><span class="e-ico">💬</span><span class="e-tx">对话找方向</span><span class="e-sub">不知道学什么</span></button>
          <button class="home-entry" id="btn-explore-m"><span class="e-ico">🔥</span><span class="e-tx">热榜找方向</span><span class="e-sub">知乎实时热点</span></button>
          <button class="home-entry" id="btn-direct-m"><span class="e-ico">✍️</span><span class="e-tx">直接构建</span><span class="e-sub">填表单一步到位</span></button>
        </div>
        <div class="tabs" id="plan-mode-tabs" style="width:100%;margin-bottom:14px;">
          <button class="tab active" data-mode="direct">✍️ 直接构建计划</button>
          <button class="tab" data-mode="explore">🔥 从知乎热榜找方向</button>
        </div>

        <div id="mode-direct">
        <button class="btn btn-primary btn-lg btn-block" id="btn-wizard">🧭 推荐：引导式新建（Step by Step）</button>
        <button class="btn btn-outline btn-lg btn-block" id="btn-clarify" style="margin-top:8px;">🧭 不知道学什么？对话式找方向</button>
        <p style="color:var(--ink-3);font-size:12px;margin:8px 0 12px;text-align:center;">像手机激活一样的分步引导：目标 → 现状 → 节奏 → 出发，可视化点选不烧脑</p>
        <details style="margin-top:4px;">
          <summary style="cursor:pointer;color:var(--ink-3);font-size:12.5px;">或直接填写表单（老方式）</summary>
          <div style="margin-top:12px;">
        <div class="field">
          <label>学习目标</label>
          <div class="hint">想学会什么？越具体越好，例如："想学会 Python 数据分析，能独立做销售数据的清洗和可视化"</div>
          <textarea id="f-goal" placeholder="我想学会……"></textarea>
        </div>
        <div class="field">
          <label>当前水平（自述）</label>
          <div class="hint">随便描述，之后 AI 还会通过日常聊天帮你做更准确的微诊断</div>
          <textarea id="f-level" placeholder="比如：会一点 Excel，完全没写过代码……"></textarea>
        </div>
        <div class="field-row">
          <div class="field">
            <label>每天可投入（小时）</label>
            <input type="number" id="f-hours" min="0.5" max="12" step="0.5" value="2" />
          </div>
          <div class="field">
            <label>期望周期（周）</label>
            <input type="number" id="f-weeks" min="1" max="52" value="4" />
          </div>
        </div>
        <button class="btn btn-primary btn-lg btn-block" id="btn-start">开始 → AI 澄清与微诊断</button>
          <p style="color:var(--ink-3);font-size:12px;margin-top:12px;text-align:center;">
          学习开始前，看山会通过含学习内容的日常生活语境下的<b>自然聊天</b>（而非传统出题）粗略判断你的水平
        </p>
          </div>
        </details>
        </div><!-- /mode-direct -->

        <div id="mode-explore" style="display:none;">
          <div class="field">
            <label>你的模糊方向</label>
            <div class="hint">不用想清楚要学什么，给个大概的感觉就行——比如「想学点编程」「想变得更自律」「对做视频感兴趣」</div>
            <input type="text" id="f-direction" placeholder="我大概想往……这个方向试试" />
          </div>
          <button class="btn btn-primary btn-lg btn-block" id="btn-inspire">🔥 从知乎热榜与搜索找学习方向</button>
          <p style="color:var(--ink-3);font-size:12px;margin-top:10px;text-align:center;">
            看山会去知乎热榜和站内搜索里翻一圈，挑出适合起步的学习内容，选中后进入 Step by Step 向导继续建计划
          </p>
          <div id="inspire-slot"></div>
        </div>
      </div>
    </div>`);

  /* ---- 计划列表 ---- */
  const listSlot = page.querySelector('#plan-list');
  if (plans.length === 0) {
    listSlot.innerHTML = `
      <div class="card dash-empty">
        ${kanshan('sleep', 110)}
        <p>看山打瞌睡了，创建第一个计划叫醒它。</p>
      </div>`;
  } else {
    const active = getActivePlanId();
    listSlot.innerHTML = plans
      .map((p) => {
        const [cls, label] = STATUS_CHIP[p.status] || STATUS_CHIP.planned;
        const isActive = p.id === (active || plans[0]?.id);
        return `
        <div class="card plan-item ${isActive ? 'plan-active' : ''}" data-id="${esc(p.id)}">
          <div class="plan-info">
            <div class="t">${esc(p.title)} ${isActive ? '<span class="chip chip-blue">当前</span>' : ''}</div>
            <div class="d">
              <span class="chip ${cls}">${label}</span>
              目标：${esc(p.goalText.slice(0, 40))}${p.goalText.length > 40 ? '…' : ''}
              · ${esc((p.updatedAt || '').slice(0, 10))} 更新
            </div>
          </div>
          <div class="plan-actions">
            <button class="btn btn-primary btn-sm act-open">${p.status === 'planned' ? '查看路径' : '继续'}</button>
            <button class="btn btn-outline btn-sm act-del">删除</button>
          </div>
        </div>`;
      })
      .join('');

    listSlot.querySelectorAll('.plan-item').forEach((cardEl) => {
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
  }

  /* ---- 新建计划：模式切换 + 热榜探索 ---- */
  const modeTabs = page.querySelectorAll('#plan-mode-tabs .tab');
  modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      modeTabs.forEach((t) => t.classList.toggle('active', t === tab));
      const explore = tab.dataset.mode === 'explore';
      page.querySelector('#mode-direct').style.display = explore ? 'none' : '';
      page.querySelector('#mode-explore').style.display = explore ? '' : 'none';
    });
  });

  // 移动端宫格入口：行为与桌面入口一一对应（宫格仅窄屏显示，桌面 DOM 与交互不变）
  page.querySelector('#btn-wizard-m')?.addEventListener('click', () => page.querySelector('#btn-wizard').click());
  page.querySelector('#btn-clarify-m')?.addEventListener('click', () => page.querySelector('#btn-clarify').click());
  page.querySelector('#btn-direct-m')?.addEventListener('click', () => modeTabs[0]?.click());
  page.querySelector('#btn-explore-m')?.addEventListener('click', () => modeTabs[1]?.click());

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
