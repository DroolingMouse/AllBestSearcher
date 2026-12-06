// 登录 / 注册页：「使用知乎账号登录」为主推入口（自动建号/进入），用户名密码为折叠的备用方式
import { api, authApi, setToken, getToken } from '../api.js';
import { el, esc, toast, kanshan, APP_NAME } from '../ui.js';

export function renderAuth() {
  const main = document.getElementById('main');
  // 知乎登录回跳落地（#/auth?zlogin=<一次性码>｜oauth=error&reason=…，来自知乎重定向）
  const backQuery = new URLSearchParams((location.hash.split('?')[1] || ''));
  const zlogin = backQuery.get('zlogin');
  const oauthErr = backQuery.get('oauth') === 'error' ? backQuery.get('reason') || '授权未完成' : '';

  main.innerHTML = '';

  const page = el(`
    <div class="auth-wrap">
      <div class="hero hero-kanshan">
        <div class="hero-text">
          <h1><span class="hl">${APP_NAME}</span></h1>
          <p>从一个想学的方向出发，用知乎真题检验学习成果。</p>
        </div>
        ${kanshan('greet', 128, 'hero-mascot', '刘看山跟你打招呼')}
      </div>
      <div class="card auth-card">
        <h2>开始学习</h2>
        <button class="btn btn-zhihu btn-lg btn-block" id="btn-zhihu-login">
          <span class="zhihu-logo" aria-hidden="true">知</span>使用知乎账号登录
        </button>
        <p class="zhihu-login-sub">授权后进入学习账户，可按收藏和关注推荐学习方向。</p>
        <div class="auth-alt" id="guest-alt">
          <button class="btn btn-ghost btn-lg btn-block" id="btn-guest">
            免注册体验示例计划
          </button>
          <p class="zhihu-login-sub">可体验测验、复盘和学习地图。游客有独立 AI 额度，计划会定期清理。</p>
        </div>
        <div id="zhihu-login-hint" role="status" class="zhihu-login-hint" style="display:none;"></div>

        <details class="auth-alt" id="auth-alt">
          <summary>使用用户名和密码</summary>
          <div class="tabs" id="auth-tabs">
            <button class="tab active" data-mode="login">登录</button>
            <button class="tab" data-mode="register">注册</button>
          </div>

          <form id="auth-form">
            <div class="field">
              <label for="a-username">用户名</label>
              <input type="text" id="a-username" maxlength="20" autocomplete="username" placeholder="2~20 位中文、字母、数字或下划线" />
            </div>
            <div class="field" id="f-nickname" style="display:none;">
              <label for="a-nickname">昵称（选填）</label>
              <input type="text" id="a-nickname" maxlength="20" placeholder="别人怎么称呼你" />
            </div>
            <div class="field">
              <label for="a-password">密码</label>
              <input type="password" id="a-password" maxlength="64" autocomplete="current-password" placeholder="至少 6 位" />
            </div>
            <div class="field" id="f-confirm" style="display:none;">
              <label for="a-confirm">确认密码</label>
              <input type="password" id="a-confirm" maxlength="64" autocomplete="new-password" placeholder="再输入一遍密码" />
            </div>
            <div id="auth-err" class="auth-err" role="alert" style="display:none;"></div>
            <button type="submit" class="btn btn-primary btn-lg btn-block" id="btn-auth">登录</button>
          </form>
        </details>
        <details class="auth-help">
          <summary>知乎授权遇到问题</summary>
          <p>可检查知乎账号是否已绑定手机号，也可使用用户名和密码。</p>
        </details>
      </div>
    </div>`);

  const errBox = page.querySelector('#auth-err');
  function showErr(msg) {
    errBox.textContent = msg;
    errBox.style.display = '';
  }

  /* ---- 知乎登录（主推）---- */
  const zhihuBtn = page.querySelector('#btn-zhihu-login');
  const hint = page.querySelector('#zhihu-login-hint');
  async function startZhihuLogin() {
    zhihuBtn.disabled = true;
    try {
      const out = await api.zhihuLoginAuthorize();
      if (out.status === 'not_configured') {
        hint.style.display = '';
        hint.textContent = out.message;
        zhihuBtn.disabled = false;
        return;
      }
      // 本地预览提示：授权完成后知乎会重定向到回调域名（部署实例），本地开发时登录会话发生在部署站
      const redirectOrigin = (() => {
        try {
          return new URL(out.url).origin && new URL(new URL(out.url).searchParams.get('redirect_uri')).origin;
        } catch {
          return '';
        }
      })();
      if (redirectOrigin && redirectOrigin !== location.origin) {
        hint.style.display = '';
        hint.textContent = `完成知乎授权后将进入 ${redirectOrigin} 的学习账户（回调地址所登记的部署实例）`;
      }
      toast('正在跳转知乎授权页…', 'ok');
      location.href = out.url;
    } catch (err) {
      toast(err.message, 'err');
      zhihuBtn.disabled = false;
    }
  }
  zhihuBtn.addEventListener('click', startZhihuLogin);

  /* ---- 免注册体验：评审/路演的最短路径（服务端即时建隔离游客账号 + 注入示例计划）---- */
  const guestBtn = page.querySelector('#btn-guest');
  guestBtn.addEventListener('click', async () => {
    guestBtn.disabled = true;
    const idleHtml = guestBtn.innerHTML;
    guestBtn.textContent = '正在准备示例计划…';
    try {
      const out = await authApi.guest();
      setToken(out.token);
      toast('已进入体验模式：示例计划已就绪，随便点', 'ok');
      location.hash = '#/home';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } catch (err) {
      showErr(err.message);
    } finally {
      guestBtn.disabled = false;
      guestBtn.innerHTML = idleHtml;
    }
  });

  /* ---- 一键体验入口：外链写成 https://<站点>/?guest=1 即"打开就进"，评委零操作 ----
     用 replaceState 清掉参数，避免用户主动登出后又被自动拉回游客态。 */
  if (new URLSearchParams(location.search).get('guest') === '1' && !zlogin && !getToken()) {
    const clean = new URL(location.href);
    clean.searchParams.delete('guest');
    history.replaceState(null, '', clean.pathname + clean.hash);
    guestBtn.click();
  }

  // 登录页初始状态：知乎登录是否可用 + 回跳处理
  (async () => {
    if (zlogin) {
      // 知乎授权回跳：一次性码换应用 token
      zhihuBtn.disabled = true;
      try {
        const out = await api.oauthLoginExchange(zlogin);
        setToken(out.token);
        toast(`登录成功，欢迎你，${out.user.nickname || out.user.username}！`, 'ok');
        // replace 而非赋值：把本次回跳地址（带一次性登录码）从历史记录里换掉，
        // 否则登录后按返回会再次落回 #/auth?zlogin=…，换码失败并显示「登录码已过期」
        location.replace('#/home');
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        return;
      } catch (err) {
        // 失败原因显示在知乎登录按钮下方（showErr 的错误框在折叠的账号密码区内，这里不展开就看不见）
        hint.style.display = '';
        hint.textContent = '知乎登录未完成：' + err.message;
      } finally {
        zhihuBtn.disabled = false;
      }
    } else if (oauthErr) {
      hint.style.display = '';
      hint.textContent = '知乎登录未完成：' + decodeURIComponent(oauthErr);
    }
    try {
      const st = await api.oauthStatus();
      if (!st.configured) {
        zhihuBtn.disabled = true;
        hint.style.display = '';
        hint.textContent = st.message || '知乎登录暂未开放，请使用用户名密码方式';
      }
    } catch {
      /* 状态不可知时保持按钮可用，点击后由服务端如实报错 */
    }
  })();

  /* ---- 用户名密码（折叠备用）---- */
  let mode = 'login';
  const tabs = page.querySelectorAll('#auth-tabs .tab');

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      mode = tab.dataset.mode;
      tabs.forEach((t) => t.classList.toggle('active', t === tab));
      page.querySelector('#f-nickname').style.display = mode === 'register' ? '' : 'none';
      page.querySelector('#f-confirm').style.display = mode === 'register' ? '' : 'none';
      page.querySelector('#btn-auth').textContent = mode === 'register' ? '注册并进入' : '登录';
      errBox.style.display = 'none';
    });
  });

  page.querySelector('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = page.querySelector('#a-username').value.trim();
    const password = page.querySelector('#a-password').value;
    const nickname = page.querySelector('#a-nickname').value.trim();
    const confirm = page.querySelector('#a-confirm').value;

    errBox.style.display = 'none';
    if (!username || !password) {
      return showErr('请填写用户名和密码');
    }
    if (mode === 'register') {
      if (!/^[\u4e00-\u9fa5A-Za-z0-9_]{2,20}$/.test(username)) {
        return showErr('用户名需为 2~20 位中文、字母、数字或下划线');
      }
      if (password.length < 6) return showErr('密码至少 6 位');
      if (password !== confirm) return showErr('两次输入的密码不一致');
    }

    const btn = page.querySelector('#btn-auth');
    btn.disabled = true;
    btn.textContent = mode === 'register' ? '正在注册…' : '正在登录…';
    try {
      const out =
        mode === 'register'
          ? await authApi.register({ username, password, nickname })
          : await authApi.login({ username, password });
      setToken(out.token);
      toast(mode === 'register' ? `注册成功，欢迎你，${out.user.nickname || out.user.username}！` : '登录成功', 'ok');
      location.hash = '#/home';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } catch (err) {
      showErr(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = mode === 'register' ? '注册并进入' : '登录';
    }
  });

  main.appendChild(page);
}
