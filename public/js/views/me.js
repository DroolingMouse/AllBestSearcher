// 我的：个人卡 + 知识指纹 + 偏好与入口 + 账号与服务（主栏）｜ 学习护照 + 关于看山（侧栏）
// 版面按 docs/我的页-版面优化方案.md：页头 + .cols 双栏（侧栏 340px sticky），指纹/护照/额度的请求与保存逻辑不变。
// 头像：知乎 OAuth 授权后使用知乎头像（users.avatar_url），无头像回落首字母。
import { api, authApi, setToken, setActivePlanId } from '../api.js';
import { el, esc, toast, getTheme, toggleTheme, APP_NAME } from '../ui.js';
import { openOnboarding } from '../onboarding.js';

// 头像统一渲染：有知乎头像用图（no-referrer 防盗链兜底），否则首字母
function avatarInner(user, cls = '') {
  if (user?.avatarUrl) return `<img class="avatar-img ${cls}" src="${esc(user.avatarUrl)}" alt="" referrerpolicy="no-referrer" />`;
  return esc((user?.nickname || user?.username || '？').slice(0, 1).toUpperCase());
}

export function renderMe(user, session, navigate) {
  const main = document.getElementById('main');
  // OAuth 回调落地提示（#/me?oauth=success｜error&reason=…，来自知乎重定向）
  const oauthQuery = new URLSearchParams((location.hash.split('?')[1] || ''));
  const oauthFlag = oauthQuery.get('oauth');
  if (oauthFlag === 'success') toast('✅ 知乎授权成功，知识指纹已更新', 'ok');
  if (oauthFlag === 'error') toast(`知乎授权未完成：${oauthQuery.get('reason') || '请重试'}`, 'err');
  if (oauthFlag) history.replaceState(null, '', location.pathname + location.search + '#/me');
  main.innerHTML = '';

  const plan = session?.plan;
  const stages = plan?.stages || [];
  // 个人卡四格统计（全部由 session.plan 派生，不加接口）
  const statTopics = stages.reduce((a, s) => a + (s.topics?.length || 0), 0);
  const statReviewed = stages.filter((s) => s.status === 'reviewed').length;
  const statWeeks = stages.reduce((a, s) => a + Number(s.weeks || 0), 0);
  const dark = getTheme() === 'dark';

  const page = el(`
    <div class="stack me-page">
      <div class="page-head">
        <h1>👤 我的
          <span class="page-actions"><button class="btn btn-outline btn-sm" id="btn-onboarding" type="button">📖 新手指南</button></span>
        </h1>
        <p class="page-sub">学习护照、兴趣画像与账号偏好。</p>
      </div>

      <div class="me-cols">
          <div class="card me-profile">
            <div class="me-avatar-row">
              <div class="avatar-big me-avatar">${avatarInner(user)}</div>
              <div class="me-id">
                <h2>${esc(user?.nickname || user?.username || '')}</h2>
                <p>@${esc(user?.username || '')} · ${esc((user?.createdAt || '').slice(0, 10))} 加入${user?.avatarUrl ? ' · 头像来自知乎' : ''}</p>
              </div>
            </div>
            ${
              plan
                ? `<a class="me-plan" href="#/stages"><span>当前计划 <b>${esc(plan.title)}</b></span><span class="me-arrow">→</span></a>
              <div class="me-stats">
                <a class="me-stat" href="#/stages"><b>${stages.length}</b><span>阶段</span></a>
                <a class="me-stat" href="#/stages"><b>${statTopics}</b><span>知识点</span></a>
                <a class="me-stat" href="#/dashboard"><b>${statReviewed}</b><span>已复盘</span></a>
                <a class="me-stat" href="#/stages"><b>${statWeeks}</b><span>周</span></a>
              </div>`
                : '<p class="pe-hint" style="margin-top:10px;">还没有进行中的学习计划，<a href="#/new-plan">去建一个 →</a></p>'
            }
          </div>
        <!-- 主栏：能做的事 -->
        <div class="stack cols-main">
          <div class="card">
            <h3>🧭 让看山更懂你 <span class="chip chip-blue">知识指纹 · 全程可选</span></h3>
            <p class="pe-hint" style="margin:4px 0 10px;">兴趣画像用于推荐学习方向和定制学习地图，可随时补充。</p>
            <div id="fp-slot" class="pe-hint">正在读取知识指纹…</div>
          </div>

          <div class="card">
            <h3>⚙️ 偏好与入口</h3>
            <button class="me-row" id="row-theme" type="button" role="switch" aria-checked="${dark}">
              <span>🌙 深色模式</span>
              <span class="me-switch ${dark ? 'on' : ''}" id="theme-switch" aria-hidden="true"><i></i></span>
            </button>
            <div class="me-entries">
              <a class="me-chip" href="#/experiences">🗄️ 经验库${session?.experiences?.length ? ` <b>${session.experiences.length}</b>` : ''}</a>
              <a class="me-chip" href="#/home">🗂️ 我的计划</a>
              <a class="me-chip" href="#/dashboard">📊 看板</a>
              <a class="me-chip" href="#/assets/map">🗺️ 地图</a>
              <a class="me-chip" href="#/assets/album">📷 相册</a>
            </div>
          </div>

          <div class="card">
            <h3>🔗 账号与服务</h3>
            <div id="quota-slot" class="pe-hint" title="查询额度本身不消耗知乎接口配额">正在读取今日搜索额度…</div>
            <div class="me-foot">
              <span class="pe-hint">学习数据按账号隔离保存于 ${esc(APP_NAME)}，退出后再次登录可完整恢复</span>
              <button class="btn btn-danger-soft btn-sm" id="btn-logout" type="button">退出登录</button>
            </div>
          </div>
        </div>

        <!-- 侧栏：身份与成就 -->
        <aside class="stack cols-side me-side">
          <div class="card">
            <h3>🛂 我的学习护照 <span class="chip chip-blue">行程即学习</span></h3>
            <div id="passport-slot" class="pe-hint">正在盖章…</div>
            <div style="margin-top:10px;"><button class="btn btn-outline btn-sm" id="btn-passport-share" type="button">📋 复制分享文案</button></div>
          </div>

          <details class="card me-about">
            <summary>🐾 关于看山 <span class="me-arrow">▾</span></summary>
            <div class="me-about-body">
              <div class="kanshan-figure-card">
                <img src="/img/kanshan/about-silhouettes.jpg" loading="lazy" alt="刘看山三视图" />
              </div>
              <p class="me-about-tx">本应用的 AI 学习伙伴由知乎官方吉祥物<b>刘看山</b>担任：一只北极狐和鲸鱼结合的神秘生物，负责帮你诊断水平、规划路径、出题阅卷和复盘沉淀。</p>
              <p class="pe-hint">刘看山形象 © 知乎 · 本页面为黑客松 Demo，非商业用途</p>
            </div>
          </details>
        </aside>
      </div>
    </div>`);

  page.querySelector('#btn-onboarding').addEventListener('click', () => openOnboarding());

  // 主题切换只更新开关态（本页无图表，不需要整页重渲染/重发请求）
  page.querySelector('#row-theme').addEventListener('click', () => {
    toggleTheme();
    const enabled = getTheme() === 'dark';
    page.querySelector('#row-theme').setAttribute('aria-checked', String(enabled));
    page.querySelector('#theme-switch').classList.toggle('on', enabled);
  });

  // 知乎开放平台搜索额度（压成一行；查询本身不消耗额度，完整部署说明只进 title）
  loadQuota();
  async function loadQuota() {
    const slot = page.querySelector('#quota-slot');
    try {
      const out = await api.zhihuQuota();
      if (!out?.configured || !Array.isArray(out.items)) {
        slot.innerHTML = '⚠️ 知乎开放平台暂未配置（部署者信息见 title）';
        slot.title = '未配置知乎开放平台密钥：资源检索功能暂不可用，需在 .env 配置后重启';
        return;
      }
      slot.innerHTML = `
        <div class="me-quota">
          ${out.items
            .map((q) => `<span class="me-quota-item">🔍 ${esc(q.apiName || q.apiId)} 今日剩余 <b>${q.remaining ?? '-'}</b> / ${q.total ?? '-'}</span>`)
            .join('')}
        </div>`;
    } catch {
      slot.innerHTML = '额度信息暂不可用，请稍后重试';
    }
  }

  // 知识指纹（3.0 双轨）：oauth 未配置 → 入口如实禁用并在 title 留部署说明；manual 轨随时可用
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
    const oauthBtn = `<button class="btn btn-outline btn-sm" id="btn-oauth" ${oauthReady ? '' : 'disabled'} title="${
      oauthReady ? '跳转知乎授权页，授权后自动更新指纹与头像' : '缺少回调地址（ZHIHU_OAUTH_REDIRECT_URI）：需部署后把与开放平台登记一致的公网 HTTPS 地址填入 .env'
    }">🔗 ${oauthReady ? '用知乎账号连接' : '用知乎账号连接 · 待配置回调地址'}</button>`;
    const manualBtn = `<button class="btn btn-outline btn-sm" id="btn-fp-manual">${fp ? '✏️ 更新手工画像' : '✍️ 手工填写兴趣'}</button>`;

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
          ? `<div class="me-fp-status">${sourceChip}<span class="pe-hint">更新于 ${esc(String(fp.updatedAt || '').slice(0, 10))}</span>
              <span class="flex-sp"></span>${oauthBtn}${manualBtn}${fp ? '<button class="btn btn-danger-soft btn-sm" id="btn-fp-clear">清除</button>' : ''}</div>
      <dl class="me-facts">
        ${domainsHtml ? `<div class="me-fact"><dt>兴趣领域</dt><dd>${domainsHtml}</dd></div>` : ''}
        ${depthHtml ? `<div class="me-fact"><dt>大致水平</dt><dd>${esc(depthHtml)}</dd></div>` : ''}
        ${fp.style ? `<div class="me-fact"><dt>学习风格</dt><dd>${esc(fp.style)}</dd></div>` : ''}
        ${fp.followees?.length ? `<div class="me-fact"><dt>关注答主</dt><dd>@${esc(fp.followees.join('、@'))}</dd></div>` : ''}
      </dl>`
          : `<div class="me-fp-empty">
              <img src="/img/kanshan/sleep.gif" alt="看山睡着了" />
              <div class="me-fp-empty-tx">
                <b>还没有知识指纹</b>
                <p>连接知乎账号或手工填写，看山就能定制诊断开场与学习地图。</p>
              </div>
              <div class="me-fp-empty-btns">${oauthBtn}${manualBtn}</div>
            </div>`
      }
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
        <div class="me-fp-form">
          <div class="field">
            <label for="fp-domains">感兴趣的领域（逗号分隔，如：不定积分, 康德的哲学, 精酿啤酒）</label>
            <input id="fp-domains" style="width:100%;" placeholder="至少填一个领域，或粘贴下面的收藏标题" />
          </div>
          <div class="field">
            <label for="fp-level">这些领域你大概什么水平？（一句话）</label>
            <input id="fp-level" style="width:100%;" placeholder="如：会算导数但很久没碰了 / 完全没接触过" />
          </div>
          <div class="field">
            <label for="fp-style">学习风格偏好</label>
            <select id="fp-style" style="width:100%;">
              <option value="">说不清，让 AI 判断</option>
              ${styles.map((s) => `<option value="${s}">${s}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="fp-titles">粘贴几条你的知乎收藏/感兴趣内容标题（每行一条，可选）</label>
            <textarea id="fp-titles" style="width:100%;min-height:64px;" placeholder="标题会交给 AI 归纳兴趣领域，不会保存原文"></textarea>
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

  // 知乎学习护照：收藏夹=签证页、地图=行程页、以答代考发布记录=入境章、攻略=纪念册。
  // 签证页在 oauth 未接入时如实显示「待签发」，绝不伪造授权状态
  loadPassport();
  async function loadPassport() {
    const slot = page.querySelector('#passport-slot');
    try {
      const [fpOut, album] = await Promise.all([api.myFingerprint(), api.albumList().catch(() => ({ photos: [] }))]);
      const p = session?.plan;
      const visaOk = fpOut.fingerprint?.source === 'oauth';
      const visaTxt = visaOk ? '已签发 · 知乎授权' : fpOut.fingerprint?.source === 'manual' ? '手工登记' : '待签发';
      const stamps = (session?.quizzes || []).filter((q) => q.mode === 'real' && q.status === 'graded' && q.result?.publishReady).length;
      const cur = p?.stages?.find((s) => ['tested', 'reviewed'].includes(s.status)) || p?.stages?.[0];
      const photoCount = (album.photos || []).length;
      const tiles = [
        { href: '#/me', icon: '🛂', name: '签证页', val: visaTxt, cls: visaOk ? 'ok' : '' },
        { href: p?.route ? '#/assets/map' : '', icon: '🗺️', name: '行程页', val: p?.route ? `${esc(p.route.province)} · ${p.route.stations.length} 站` : '未开行程', cls: p?.route ? 'ok' : 'lock' },
        { href: cur ? `#/quiz/${esc(cur.id)}` : '', icon: '🔖', name: '入境章', val: stamps > 0 ? `${stamps} 枚` : '未盖章', cls: stamps > 0 ? 'ok' : 'lock' },
        { href: '#/assets/album', icon: '📸', name: '纪念册', val: `${photoCount} 张`, cls: photoCount > 0 ? 'ok' : 'lock' }
      ];
      slot.innerHTML = `
        <div class="me-stamps">
          ${tiles
            .map(
              (t) => `
            <a class="me-stamp ${t.cls}" ${t.href ? `href="${t.href}"` : 'role="button"'} title="${t.name}：${t.val}">
              <span class="ms-icon">${t.icon}</span><span class="ms-name">${t.name}</span><span class="ms-val">${t.val}</span>
            </a>`
            )
            .join('')}
        </div>
        <div class="me-stamp-grad ${p?.travel?.days?.length ? 'ok' : 'lock'}">
          🎓 毕业纪念册 · ${p?.travel?.days?.length ? `《${esc(p.travel.title)}》${p.travel.days.length} 天行程已备好` : '走完全部阶段后由看山执笔'}
        </div>`;
      page.querySelector('#btn-passport-share').addEventListener('click', () => {
        const goal = esc(session?.goal?.text || p?.title || '自学进阶');
        const text =
          `我正在「看山知山」把学习计划走成一场毕业旅行🚂\n` +
          `🎯 目标：${goal}\n` +
          `🗺️ 行程：${p?.route ? `${p.route.province}线 · ${p.route.stations.length} 站沙盘` : '路线规划中'}\n` +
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
    if (!window.confirm('确定退出当前账号吗？')) return;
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
