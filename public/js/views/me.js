// 我的：账号信息 + 主题切换 + 关于看山 + 快捷入口 + 退出登录
import { api, authApi, setToken, setActivePlanId } from '../api.js';
import { el, esc, toast, getTheme, toggleTheme, kanshan, APP_NAME } from '../ui.js';
import { openOnboarding } from '../onboarding.js';

export function renderMe(user, session, navigate) {
  const main = document.getElementById('main');
  // OAuth 回调落地提示（#/me?oauth=success｜error&reason=…，来自知乎重定向）
  const oauthQuery = new URLSearchParams((location.hash.split('?')[1] || ''));
  const oauthFlag = oauthQuery.get('oauth');
  if (oauthFlag === 'success') toast('✅ 知乎授权成功，知识指纹已更新', 'ok');
  if (oauthFlag === 'error') toast(`知乎授权未完成：${oauthQuery.get('reason') || '请重试'}`, 'err');
  if (oauthFlag) history.replaceState(null, '', location.pathname + location.search + '#/me');
  main.innerHTML = '';

  const page = el(`
    <div class="page-sm stack">
      <div class="grid-2">
        <div class="stack">
          <div class="card" style="text-align:center;padding:28px;">
            <div class="avatar-big">${esc((user?.nickname || user?.username || '？').slice(0, 1).toUpperCase())}</div>
            <h2 style="margin-top:10px;">${esc(user?.nickname || user?.username || '')}</h2>
            <p style="color:var(--ink-3);font-size:12.5px;">@${esc(user?.username || '')} · ${esc((user?.createdAt || '').slice(0, 10))} 加入</p>
            ${session?.plan ? `<p style="color:var(--ink-2);font-size:13px;margin-top:8px;">当前计划：<b>${esc(session.plan.title)}</b></p>` : '<p style="color:var(--ink-3);font-size:12.5px;margin-top:8px;">还没有进行中的学习计划</p>'}
          </div>

          <div class="card">
            <h3>🛂 知乎学习护照 <span class="chip chip-blue">行程即学习</span></h3>
            <div id="passport-slot" style="color:var(--ink-3);font-size:12.5px;">正在盖章…</div>
            <div style="margin-top:10px;"><button class="btn btn-outline btn-sm" id="btn-passport-share">📋 复制分享文案</button></div>
          </div>

          <div class="card">
            <h3>🐾 关于看山</h3>
            <div class="kanshan-figure-card">
              <img src="/img/kanshan/about-silhouettes.jpg" loading="lazy" alt="刘看山三视图" />
            </div>
            <p style="color:var(--ink-2);font-size:12.5px;margin-top:10px;">
              本应用的 AI 学习伙伴由知乎官方吉祥物<b>刘看山</b>担任：一只北极狐和鲸鱼结合的神秘生物，
              负责帮你诊断水平、规划路径、出题阅卷和复盘沉淀。
            </p>
            <p style="color:var(--ink-3);font-size:11.5px;margin-top:4px;">刘看山形象 © 知乎 · 本页面为黑客松 Demo，非商业用途</p>
          </div>
        </div>

        <div class="stack">
          <div class="card">
            <h3>⚙️ 设置与入口</h3>
            <div class="me-row" id="row-theme"><span>🌙 深色模式</span><button class="btn btn-outline btn-sm">${getTheme() === 'dark' ? '已开启 · 点击切换' : '未开启 · 点击开启'}</button></div>
            <div class="me-row" id="row-onboarding" role="button" title="再看一遍看山的新手指南"><span>📖 新手指南</span><span class="me-arrow">→</span></div>
            <a class="me-row" href="#/experiences"><span>🗄️ 我的经验库</span><span class="me-arrow">→</span></a>
            <a class="me-row" href="#/home"><span>🗂️ 管理我的计划</span><span class="me-arrow">→</span></a>
            <a class="me-row" href="#/dashboard"><span>📊 数据看板</span><span class="me-arrow">→</span></a>
          </div>

          <div class="card">
            <h3>🧭 知识指纹 <span class="chip chip-blue">兴趣画像 · 全程可选</span></h3>
            <p style="color:var(--ink-2);font-size:12.5px;margin:4px 0 10px;">
              你的知识画像/兴趣指纹：让看山的诊断开场更有针对性、学习地图初始地貌更贴近你。不填也不影响任何功能。
            </p>
            <div id="fp-slot" style="color:var(--ink-3);font-size:12.5px;">正在读取知识指纹…</div>
          </div>

          <div class="card">
            <h3>🔗 知乎开放平台
              <span class="chip chip-blue">搜索能力驱动</span>
            </h3>
            <p style="color:var(--ink-2);font-size:12.5px;margin:4px 0 10px;">
              学习路径中的「知乎相关讨论」由知乎开放平台搜索接口（知乎搜索 + 全网搜索）提供，结果带溯源链接与来源标注，服务端缓存 24 小时以节约额度。
            </p>
            <div id="quota-slot" style="color:var(--ink-3);font-size:12.5px;">正在读取今日搜索额度…</div>
          </div>
        </div>
      </div>

      <div class="card" style="text-align:center;">
        <button class="btn btn-danger-soft btn-block" id="btn-logout">⎋ 退出登录</button>
        <p style="color:var(--ink-3);font-size:11.5px;margin-top:10px;">学习数据按账号隔离存储于 ${esc(APP_NAME)}，退出后再次登录可完整恢复</p>
      </div>
    </div>`);

  page.querySelector('#row-onboarding').addEventListener('click', () => openOnboarding());

  page.querySelector('#row-theme').addEventListener('click', () => {
    toggleTheme();
    renderMe(user, session, navigate);
  });

  // 知乎开放平台搜索额度展示（查询本身不消耗额度）
  loadQuota();
  async function loadQuota() {
    const slot = page.querySelector('#quota-slot');
    try {
      const out = await api.zhihuQuota();
      if (!out?.configured || !Array.isArray(out.items)) {
        slot.innerHTML = '⚠️ 未配置知乎开放平台密钥，资源检索功能暂不可用';
        return;
      }
      slot.innerHTML = out.items
        .map(
          (q) => `
        <div class="me-row" style="border-top:1px solid var(--line,#eef0f3);">
          <span>${esc(q.apiName || q.apiId)}</span>
          <span style="color:var(--ink-2);font-size:12.5px;">今日剩余 <b>${q.remaining ?? '-'}</b> / ${q.total ?? '-'}</span>
        </div>`
        )
        .join('');
    } catch {
      slot.innerHTML = '额度信息暂不可用，请稍后重试';
    }
  }

  // 知识指纹（3.0 双轨）：oauth 未配置 → 入口如实显示「开赛后开放」且禁用；manual 轨随时可用
  loadFingerprint();
  async function loadFingerprint() {
    const slot = page.querySelector('#fp-slot');
    let out;
    try {
      out = await api.myFingerprint();
    } catch {
      slot.innerHTML = '知识指纹状态暂不可用，请稍后重试';
      return;
    }
    const fp = out.fingerprint;
    const oauthReady = Boolean(out.oauth?.configured);
    const sourceChip =
      fp?.source === 'oauth'
        ? '<span class="chip chip-green">来源：知乎授权</span>'
        : fp?.source === 'manual'
          ? '<span class="chip chip-blue">来源：手工录入</span>'
          : '';
    const domainsHtml = fp?.domains?.length
      ? fp.domains
          .map(
            (d) =>
              `<span class="zhihu-res-chip" title="${esc(d.evidence || '')}">${esc(d.name)} ${d.weight >= 0.66 ? '●●●' : d.weight >= 0.34 ? '●●○' : '●○○'}</span>`
          )
          .join(' ')
      : '';
    const depthHtml = fp?.depth
      ? Object.entries(fp.depth)
          .map(([k, v]) => `${esc(k)}：${esc(v)}`)
          .join('，')
      : '';
    slot.innerHTML = `
      ${
        fp
          ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">${sourceChip}<span style="color:var(--ink-3);font-size:12px;">更新于 ${esc(String(fp.updatedAt || '').slice(0, 10))}</span></div>
      ${domainsHtml ? `<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">${domainsHtml}</div>` : ''}
      ${depthHtml ? `<p style="color:var(--ink-2);font-size:12.5px;margin-top:8px;">自评水平：${depthHtml}</p>` : ''}
      ${fp.style ? `<p style="color:var(--ink-2);font-size:12.5px;margin-top:4px;">学习风格：${esc(fp.style)}</p>` : ''}
      ${fp.followees?.length ? `<p style="color:var(--ink-2);font-size:12.5px;margin-top:4px;">关注答主：@${esc(fp.followees.join('、@'))}</p>` : ''}`
          : `<p style="color:var(--ink-3);font-size:12.5px;">尚未录入。下面的手工录入随时可用；${
              oauthReady ? '也可以直接用知乎账号一键授权。' : '知乎账号授权需先配置回调地址（ZHIHU_OAUTH_REDIRECT_URI）后开放，届时在此处一键授权。'
            }</p>`
      }
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line,#eef0f3);">
        <button class="btn btn-outline btn-sm" id="btn-oauth" ${oauthReady ? '' : 'disabled'} title="${oauthReady ? '跳转知乎授权页' : '缺少回调地址（ZHIHU_OAUTH_REDIRECT_URI）：需部署后把与开放平台登记一致的公网 HTTPS 地址填入 .env'}">🔗 知乎账号授权 · ${oauthReady ? '去授权' : '待配置回调地址'}</button>
        <button class="btn btn-outline btn-sm" id="btn-fp-manual">${fp ? '✏️ 更新手工画像' : '✍️ 手工录入画像'}</button>
        ${fp ? '<button class="btn btn-danger-soft btn-sm" id="btn-fp-clear">清除</button>' : ''}
      </div>
      <div id="fp-form-slot"></div>`;

    page.querySelector('#btn-oauth').addEventListener('click', async () => {
      if (!oauthReady) return; // 禁用态不响应（合规红线：绝不伪造授权状态）
      try {
        const res = await api.oauthAuthorize();
        if (res.status === 'not_configured') {
          toast(res.message || '知乎 OAuth 将于开赛后接入', 'err');
          return;
        }
        if (res.url) location.href = res.url;
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    page.querySelector('#btn-fp-clear')?.addEventListener('click', async () => {
      try {
        await api.deleteFingerprint();
        toast('知识指纹已清除', 'ok');
        loadFingerprint();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    page.querySelector('#btn-fp-manual').addEventListener('click', () => {
      const formSlot = page.querySelector('#fp-form-slot');
      if (formSlot.innerHTML) {
        formSlot.innerHTML = '';
        return;
      }
      const styles = ['长文推导', '图解速览', '动手实操', '案例拆解', '跟热点看门道'];
      formSlot.innerHTML = `
        <div class="stack" style="margin-top:10px;gap:8px;">
          <div class="field">
            <label>感兴趣的领域（逗号分隔，如：不定积分, 康德的哲学, 精酿啤酒）</label>
            <input id="fp-domains" class="stage-switch" style="width:100%;" placeholder="至少填一个领域，或粘贴下面的收藏标题" />
          </div>
          <div class="field">
            <label>这些领域你大概什么水平？（一句话）</label>
            <input id="fp-level" class="stage-switch" style="width:100%;" placeholder="如：会算导数但很久没碰了 / 完全没接触过" />
          </div>
          <div class="field">
            <label>学习风格偏好</label>
            <select id="fp-style" class="stage-switch" style="width:100%;">
              <option value="">说不清，让 AI 判断</option>
              ${styles.map((s) => `<option value="${s}">${s}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>粘贴几条你的知乎收藏/感兴趣内容标题（每行一条，可选）</label>
            <textarea id="fp-titles" class="stage-switch" style="width:100%;min-height:64px;" placeholder="标题会交给 AI 归纳兴趣领域，不会保存原文"></textarea>
          </div>
          <div><button class="btn btn-primary btn-sm" id="btn-fp-save">归纳并保存画像</button></div>
        </div>`;
      formSlot.querySelector('#btn-fp-save').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'AI 归纳中…';
        try {
          await api.saveFingerprint({
            domains: formSlot
              .querySelector('#fp-domains')
              .value.split(/[,，、\n]/)
              .map((s) => s.trim())
              .filter(Boolean),
            levelDesc: formSlot.querySelector('#fp-level').value.trim(),
            style: formSlot.querySelector('#fp-style').value,
            favoriteTitles: formSlot
              .querySelector('#fp-titles')
              .value.split('\n')
              .map((s) => s.trim())
              .filter(Boolean)
          });
          toast('知识指纹已保存', 'ok');
          loadFingerprint();
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
          btn.textContent = '归纳并保存画像';
        }
      });
    });
  }

  // 知乎学习护照（P2 概念包装）：收藏夹=签证页、地图=行程页、以答代考发布记录=入境章、攻略=纪念册。
  // 签证页在 oauth 未接入时如实显示「待签发」，绝不伪造授权状态
  loadPassport();
  async function loadPassport() {
    const slot = page.querySelector('#passport-slot');
    try {
      const [fpOut, album] = await Promise.all([api.myFingerprint(), api.albumList().catch(() => ({ photos: [] }))]);
      const plan = session?.plan;
      const visa =
        fpOut.fingerprint?.source === 'oauth'
          ? '✅ 已签发（知乎授权）'
          : fpOut.fingerprint?.source === 'manual'
            ? '📝 手工登记（知乎授权开赛后可升级）'
            : '⏳ 待签发（知乎账号授权开赛后开放）';
      const stamps = (session?.quizzes || []).filter((q) => q.mode === 'real' && q.status === 'graded' && q.result?.publishReady).length;
      const rows = [
        ['🛂 签证页（知识指纹）', visa],
        ['🗺️ 行程页（学习地图）', plan?.route ? `${esc(plan.route.province)} · ${plan.route.stations.length} 站` : '尚未开行程（生成学习路线后开通）'],
        ['🔖 入境章（以答代考）', stamps > 0 ? `${stamps} 枚 · 知乎真题回答通过预审` : '尚未盖章（完成一次以答代考即得）'],
        ['📸 纪念册（打卡相册）', `${(album.photos || []).length} 张`],
        ['🎓 毕业纪念册（旅行攻略）', plan?.travel?.days?.length ? `《${esc(plan.travel.title)}》${plan.travel.days.length} 天行程` : '走完全部阶段后由看山执笔']
      ];
      slot.innerHTML = rows.map(([k, v]) => `<div class="me-row" style="border-top:1px solid var(--line,#eef0f3);"><span>${k}</span><span style="color:var(--ink-2);font-size:12px;text-align:right;max-width:60%;">${v}</span></div>`).join('');
      page.querySelector('#btn-passport-share').addEventListener('click', () => {
        const goal = esc(session?.goal?.text || plan?.title || '自学进阶');
        const text =
          `我正在「看山知山」把学习计划走成一场毕业旅行🚂\n` +
          `🎯 目标：${goal}\n` +
          `🗺️ 行程：${plan?.route ? `${plan.route.province}线 · ${plan.route.stations.length} 站沙盘` : '路线规划中'}\n` +
          `🔖 入境章：以答代考通过 ${stamps} 次知乎真题\n` +
          `🌱 每完成一次学习-笔记-测验-复盘，沙盘就长大一格\n` +
          `和刘看山一起，用知乎回答考自己：`;
        navigator.clipboard?.writeText(text).then(
          () => toast('分享文案已复制，去知乎发帖吧', 'ok'),
          () => toast('复制失败，请手动选择文本', 'err')
        );
      });
    } catch {
      slot.innerHTML = '护照信息暂不可用，请稍后重试';
    }
  }

  page.querySelector('#btn-logout').addEventListener('click', async () => {
    try {
      await authApi.logout();
    } catch {
      /* 忽略 */
    }
    setToken('');
    setActivePlanId('');
    toast('已退出登录', 'ok');
    navigate('#/auth');
  });

  main.appendChild(page);
}
