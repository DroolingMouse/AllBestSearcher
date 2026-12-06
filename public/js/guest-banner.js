// 免登录体验横幅：评委进入游客模式后常驻顶部，明示「体验模式 + AI 体验额度」。
// 仿 quota-widget 的动态挂 body 模式：不随视图重渲染丢失；
// 数据走 /auth/guest-budget（只读限流计数桶，查询本身零消耗），30s 模块级缓存。
// 关闭（✕）只在本次会话内生效（sessionStorage），下次进入仍提示——保住「明显提示」的要求。
import { api } from './api.js';

const DISMISS_KEY = 'zhidao_guest_banner';
const CACHE_MS = 30 * 1000;
let cache = { at: 0, data: null };

function ensureDom() {
  let banner = document.querySelector('.guest-banner');
  if (banner) return banner;
  banner = document.createElement('div');
  banner.className = 'guest-banner';
  banner.innerHTML = `
    <span class="gb-text">🚀 体验模式<span class="gb-budget" role="status"></span></span>
    <button type="button" class="gb-up">用知乎登录解锁完整额度</button>
    <button type="button" class="gb-close" aria-label="本次会话关闭体验提示">✕</button>`;
  document.getElementById('app').before(banner);
  // 点击升级：直接拉起知乎 OAuth 授权页（服务端下发 authorize 地址）；未配置/失败则退回登录页
  banner.querySelector('.gb-up').addEventListener('click', async () => {
    try {
      const out = await api.zhihuLoginAuthorize();
      if (out.status === 'not_configured') {
        location.hash = '#/auth';
        return;
      }
      location.href = out.url;
    } catch {
      location.hash = '#/auth';
    }
  });
  banner.querySelector('.gb-close').addEventListener('click', () => {
    sessionStorage.setItem(DISMISS_KEY, '1');
    hide();
    document.getElementById('main').focus();
  });
  return banner;
}

function hide() {
  document.querySelector('.guest-banner')?.remove();
}

async function loadBudget() {
  if (cache.data && Date.now() - cache.at < CACHE_MS) return cache.data;
  try {
    const data = await api.guestBudget();
    cache = { at: Date.now(), data };
    return data;
  } catch {
    return null;
  }
}

// 每次侧边栏渲染时同步：非游客 / 未登录 → 移除横幅；游客 → 展示并刷新剩余次数
export async function syncGuestBanner(user) {
  if (!user || !user.guest || sessionStorage.getItem(DISMISS_KEY) === '1') {
    hide();
    return;
  }
  const banner = ensureDom();
  const out = await loadBudget();
  const slot = banner.querySelector('.gb-budget');
  if (!slot) return;
  if (out && out.guest) {
    slot.textContent = out.dailyRemaining > 0
      ? ` · AI 今日剩 ${out.dailyRemaining}/${out.dailyLimit} 次`
      : ' · 今日 AI 体验次数已用完';
  } else {
    slot.textContent = '';
  }
}
