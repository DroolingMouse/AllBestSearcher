// 新手指南：首次注册 / 登录后自动展示的分步引导（服务端按账号记「已看过」，/state 带出）；
// 之后可在「我的」页随时回看。看山出镜，六步讲完核心玩法：欢迎 → 学习闭环 → 计划你做主 → 数据看板 → 学习地图 → 随时问。
import { api } from './api.js';
import { el, esc, kanshan } from './ui.js';

const STEPS = [
  {
    gif: 'greet',
    icon: '👋',
    title: '你好呀，我是看山',
    text: '欢迎来到「看山知山」。把想学的目标告诉看山，AI 会先跟你聊几句摸清水平，再排出一条走得完的学习路径。先花 30 秒带你转一圈～',
    tips: []
  },
  {
    gif: 'greet',
    icon: '🔗',
    title: '用知乎账号，让看山认识你',
    text: '授权你的知乎账号（约 10 秒），看山就能结合你的收藏、关注给出真正属于你的方向候选——"不知道学什么"也有办法聊清楚。',
    auth: true,
    tips: ['不授权也能用，方向候选会是通用版；随时可以在「我的」页补授权']
  },
  {
    gif: 'idle',
    icon: '🗺️',
    title: '一条学习闭环',
    text: '澄清诊断 → 生成路径 → 笔记学习 → 阶段测验 → 复盘沉淀 → 动态调整。左侧边栏就是按这条闭环排的，跟着走就行。',
    tips: ['测验推荐试试「以答代考」：回答一道知乎上的真实问题，AI 对照这道题下的社区回答帮你预审，还能一键去发布']
  },
  {
    gif: 'typing',
    icon: '✏️',
    title: '计划你做主',
    text: 'AI 排的计划不合口味？在「阶段详情」页点「编辑计划」自己增删改知识点和阶段；也可以打开答疑坊直接跟我说想怎么改——我先跟你聊清楚，给出方案，你点头了我才改。',
    tips: ['两个入口改的都是同一份计划，保存后日程会自动重排']
  },
  {
    gif: 'ball',
    icon: '📊',
    title: '进度看得见',
    text: '「数据看板」里有掌握度热力图、成绩走势和薄弱知识点 Top5；每次测验都会按置信度回写掌握度，学得扎不扎实，一屏看清。',
    tips: []
  },
  {
    gif: 'walk',
    icon: '🚂',
    title: '学习地图与毕业礼物',
    text: '「学习地图」上，小火车开到哪里，黏土沙盘就长到哪里；全部阶段的复盘完成后，看山会把这条路线写成一份真实可出发的毕业旅行攻略送给你。',
    tips: ['沙盘左上角是生长进度条，完成复盘就能推动它']
  },
  {
    gif: 'greet',
    icon: '🎓',
    title: '随时问我',
    text: '右下角的「答疑」随时都在：概念术语不懂就问，想改计划也可以直接说。现在，回首页新建一个学习计划，看山陪你从第一步走到最后。'
  }
];

let dismissed = false; // 本次页面会话内只自动弹一次（route() 每次切换都会跑）

// 首次自动展示：登录 / 注册后的任意路由触发一次；看过（服务端标记）或本会话关掉过就不再弹
export function maybeShowOnboarding(user) {
  if (dismissed) return;
  if (!user || user.onboarded) {
    dismissed = true;
    return;
  }
  dismissed = true;
  openOnboarding({ firstRun: true });
}

// 打开指南（「我的」页回看用）：不计首次，看完不打标记
export function openOnboarding({ firstRun = false } = {}) {
  if (document.querySelector('.ob-mask')) return;
  let step = 0;
  const opener = document.activeElement;

  const mask = el(`
    <div class="modal-mask ob-mask">
      <div class="modal ob-modal" role="dialog" aria-modal="true" aria-labelledby="ob-title">
        <div class="ob-stage">${kanshan(STEPS[0].gif, 132, '', '看山带你逛')}</div>
        <div class="ob-body">
          <div class="ob-step-icon">${STEPS[0].icon}</div>
          <h3 class="ob-title" id="ob-title" tabindex="-1">${esc(STEPS[0].title)}</h3>
          <p class="ob-text">${esc(STEPS[0].text)}</p>
          ${STEPS[0].tips.length ? `<ul class="ob-tips">${STEPS[0].tips.map((t) => `<li>💡 ${esc(t)}</li>`).join('')}</ul>` : ''}
        </div>
        <div class="ob-dots">${STEPS.map((_, i) => `<i class="${i === 0 ? 'on' : ''}"></i>`).join('')}</div>
        <div class="ob-foot">
          <span class="ob-count">1 / ${STEPS.length}</span>
          <span class="ob-actions">
            ${firstRun ? '<button class="btn btn-ghost btn-sm" data-ob="skip">跳过</button>' : '<button class="btn btn-ghost btn-sm" data-ob="skip">关闭</button>'}
            <button class="btn btn-outline btn-sm" data-ob="prev" disabled>上一步</button>
            <button class="btn btn-primary" data-ob="next">下一步</button>
          </span>
        </div>
        ${firstRun ? '<p class="ob-note">看山已经记住你看过这份指南，之后可以在「我的」页随时回看</p>' : ''}
      </div>
    </div>`);
  document.body.appendChild(mask);
  mask.querySelector('#ob-title').focus();

  const close = () => {
    mask.remove();
    document.removeEventListener('keydown', onKey);
    const focusTarget = opener instanceof HTMLElement && opener !== document.body && opener.isConnected
      ? opener : document.getElementById('main');
    focusTarget.focus();
    if (firstRun) {
      // 看过即算（跳过 / Esc / 逐步看完都算），失败静默——下次登录还会再看到
      api.setOnboarded().catch(() => {});
    }
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const controls = [...mask.querySelectorAll('button:not(:disabled), a[href]')];
    const first = controls[0];
    const last = controls.at(-1);
    if (e.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement))) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  };
  document.addEventListener('keydown', onKey);
  mask.addEventListener('click', (e) => {
    if (e.target === mask) close();
  });

  const render = () => {
    const s = STEPS[step];
    const stage = mask.querySelector('.ob-stage');
    stage.innerHTML = kanshan(s.gif, 132, '', '看山带你逛');
    mask.querySelector('.ob-step-icon').textContent = s.icon;
    mask.querySelector('.ob-title').textContent = s.title;
    mask.querySelector('.ob-text').textContent = s.text;
    mask.querySelector('.ob-body')?.querySelector('.ob-tips')?.remove();
    mask.querySelector('.ob-body')?.querySelector('.ob-auth-slot')?.remove();
    if (s.tips.length) {
      mask.querySelector('.ob-body').insertAdjacentHTML('beforeend', `<ul class="ob-tips">${s.tips.map((t) => `<li>💡 ${esc(t)}</li>`).join('')}</ul>`);
    }
    // 知乎授权步：未授权 → 授权按钮（直接发起，约 10 秒）；已授权 → 如实显示完成态
    if (s.auth) {
      const slot = document.createElement('div');
      slot.className = 'ob-auth-slot';
      slot.style.cssText = 'margin-top:12px;';
      mask.querySelector('.ob-body').insertAdjacentHTML('beforeend', '<div class="ob-auth-slot" style="margin-top:12px;"></div>');
      const slotEl = mask.querySelector('.ob-body .ob-auth-slot');
      (async () => {
        let authorized = false;
        try {
          authorized = Boolean((await api.myFingerprint()).fingerprint);
        } catch {
          authorized = false;
        }
        slotEl.innerHTML = authorized
          ? '<div style="color:var(--green);font-weight:700;">✅ 已授权，看山认识你了</div>'
          : `<div style="display:flex;gap:8px;flex-wrap:wrap;">
               <button class="btn btn-primary btn-sm" data-auth>🔗 授权知乎账号（约 10 秒）</button>
               <button class="btn btn-outline btn-sm" data-skip-auth>先不用，继续看</button>
             </div>`;
        slotEl.querySelector('[data-auth]')?.addEventListener('click', async (e) => {
          e.target.disabled = true;
          try {
            const out = await api.oauthAuthorize('onboarding');
            if (out.status === 'not_configured') {
              slotEl.innerHTML = `<span style="color:var(--ink-3)">${esc(out.message)}</span>`;
              return;
            }
            location.href = out.url; // 授权后按 returnTo 回到首页
          } catch (err) {
            slotEl.innerHTML = `<span style="color:var(--red)">${esc(err.message)}</span>`;
            e.target.disabled = false;
          }
        });
        slotEl.querySelector('[data-skip-auth]')?.addEventListener('click', () => {
          slotEl.innerHTML = '<span style="color:var(--ink-3)">好的，先继续看～随时可以在「我的」页补授权</span>';
        });
      })();
    }
    mask.querySelectorAll('.ob-dots i').forEach((d, i) => d.classList.toggle('on', i === step));
    mask.querySelector('.ob-count').textContent = `${step + 1} / ${STEPS.length}`;
    mask.querySelector('[data-ob="prev"]').disabled = step === 0;
    const next = mask.querySelector('[data-ob="next"]');
    next.textContent = step === STEPS.length - 1 ? (firstRun ? '🚀 开始学习之旅' : '完成') : '下一步';
    mask.querySelector('#ob-title').focus();
  };

  mask.querySelectorAll('[data-ob]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.ob;
      if (act === 'skip') {
        close();
        return;
      }
      if (act === 'prev') {
        step = Math.max(0, step - 1);
        render();
        return;
      }
      if (act === 'next') {
        if (step >= STEPS.length - 1) {
          close();
          return;
        }
        step += 1;
        render();
      }
    });
  });
}
