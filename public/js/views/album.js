// 相册·旅程日记：正序时间线
// 里程碑卡片全部由既有 session 数据派生（零额外存储），地图打卡照片存 SQLite album_photos 表
import { api } from '../api.js';
import { el, esc, kanshan, toast } from '../ui.js';

// 时刻类型 → 拍立得"照片区"的渐变底、emoji、看山动作、chip 名
const KIND_META = {
  start: { icon: '🚀', grad: 'linear-gradient(155deg,#ffe3c2,#ffb98f)', mascot: 'hello', chip: 'chip-blue', name: '启程' },
  route: { icon: '🗺️', grad: 'linear-gradient(155deg,#c9e6ff,#8fc3f2)', mascot: 'walk', chip: 'chip-blue', name: '点亮地图' },
  open: { icon: '📖', grad: 'linear-gradient(155deg,#dcf3cd,#9fd8a0)', mascot: 'walk', chip: 'chip-green', name: '启程学习' },
  quiz: { icon: '📝', grad: 'linear-gradient(155deg,#ffedc4,#ffcf7a)', mascot: 'typing', chip: 'chip-amber', name: '阶段测验' },
  review: { icon: '🔁', grad: 'linear-gradient(155deg,#d9f1e3,#8fd8b2)', mascot: 'ball', chip: 'chip-green', name: '阶段复盘' },
  exp: { icon: '💡', grad: 'linear-gradient(155deg,#ffe4ee,#ffb8cd)', mascot: 'idle', chip: 'chip-amber', name: '经验沉淀' },
  adjust: { icon: '🧭', grad: 'linear-gradient(155deg,#e4dfff,#b8acf2)', mascot: 'typing', chip: 'chip-blue', name: '路径调整' },
  photo: { icon: '📸', grad: '', mascot: '', chip: 'chip-blue', name: '我的照片' }
};

// 筛选组：chips → kinds
const FILTERS = [
  ['all', '全部'],
  ['journey', '启程与地图'],
  ['study', '学习与测验'],
  ['review', '复盘与调整'],
  ['exp', '经验'],
  ['photo', '我的照片']
];
const FILTER_KINDS = {
  journey: ['start', 'route'],
  study: ['open', 'quiz'],
  review: ['review', 'adjust'],
  exp: ['exp'],
  photo: ['photo']
};

const MODE_LABEL = { questions: '看山出题', chat: '自然聊天', real: '以答代考' };

let albumFilter = 'all';

/* ---- 数据派生：从 session 现有字段合并出正序里程碑时刻 ---- */

function deriveMoments(session) {
  const plan = session?.plan || {}; // 无计划账号（知乎登录新用户）也能正常打开相册
  const stages = plan.stages || [];
  const moments = [];
  const push = (kind, at, title, sub, extra = {}) => {
    if (!at) return;
    moments.push({ kind, at, title, sub, ...extra });
  };

  push('start', session.createdAt, '学习之旅，启程！', String(session.goal?.text || '').slice(0, 60));
  if (plan.route) {
    push(
      'route',
      plan.createdAt,
      `地图点亮 · 云游${plan.route.province || '远方'}`,
      plan.route.intro || `看山铺好了 ${plan.route.stations?.length || 0} 站小火车路线`,
      { stations: plan.route.stations?.length || 0 }
    );
  }
  stages.forEach((st, i) => {
    if (st.openedAt) {
      push('open', st.openedAt, `翻开《${st.name}》第一页`, `第 ${i + 1} 站开始学习 · 计划 ${st.weeks} 周`);
    }
  });
  (session.quizzes || []).forEach((q) => {
    if (q.status !== 'graded' || !q.result?.gradedAt) return;
    const stage = stages.find((s) => s.id === q.stageId);
    const score = q.result.overall?.score;
    push(
      'quiz',
      q.result.gradedAt,
      `阶段测验 · ${stage?.name || '知识点闯关'}`,
      `${MODE_LABEL[q.mode] || '测验'} · 得分 ${score} 分${score >= 80 ? ' · 🎉 高分时刻' : ''}`,
      { score, stageName: stage?.name || '' }
    );
  });
  (session.reviews || []).forEach((r) => {
    push(
      'review',
      r.at,
      `复盘完成 · ${r.stageName || '一程到站'}`,
      String(r.summary || '').slice(0, 80),
      { errors: r.errorLessons?.length || 0, positives: r.positiveLessons?.length || 0 }
    );
  });
  (session.experiences || []).forEach((e) => {
    push(
      'exp',
      e.at,
      `沉淀经验 · ${e.title}`,
      e.type === 'error' ? '⚠️ 踩坑教训，下次绕开走' : '🌟 正面经验，继续保持',
      { expType: e.type }
    );
  });
  if (plan.lastAdjust?.at) {
    push(
      'adjust',
      plan.lastAdjust.at,
      `路径动态调整 · 第 ${plan.adjustCount || 1} 次`,
      String(plan.lastAdjust.summary || '').slice(0, 80)
    );
  }
  return moments.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/* ---- 渲染 ---- */

export function renderAlbum(session) {
  const main = document.getElementById('main');
  main.innerHTML = '';
  const plan = session?.plan || {};
  const stages = plan.stages || [];
  const doneCount = stages.filter((s) => s.status === 'reviewed').length;
  const graded = (session.quizzes || []).filter((q) => q.status === 'graded' && q.result?.overall);
  const avgScore = graded.length
    ? Math.round(graded.reduce((s, q) => s + q.result.overall.score, 0) / graded.length)
    : null;

  const page = el(`
    <div>
      <div class="page-head">
        <h1>📷 相册
          <span class="page-actions">
            <span class="chip chip-blue">旅程日记</span>
            ${plan.title ? `<span class="chip chip-green">${esc(plan.title)}</span>` : ''}
          </span>
        </h1>
        <p class="page-sub">学习路上的高光时刻都会收进这里——去地图页点「📸 打卡这一刻」，把小火车正在穿越的沙盘拍下来吧。</p>
      </div>
      ${!session?.plan
        ? `<div class="card chart-empty" style="margin-bottom:14px;">${kanshan('sleep', 92)}<div style="text-align:left;"><b>还没有新建计划，看山的相机存储卡空空的</b><br/><span style="color:var(--ink-3);font-size:12.5px;">建好计划、点亮学习地图后，这里会存满旅程高光。<a href="#/new-plan" style="color:var(--primary);">去新建第一个计划 →</a></span></div></div>`
        : ''}
      <div class="stats-row">
        <div class="stat-card"><div class="num" id="ab-n-moments">…</div><div class="label">里程碑时刻</div></div>
        <div class="stat-card"><div class="num">${doneCount}<small>/${stages.length}</small></div><div class="label">已到站的阶段</div></div>
        <div class="stat-card"><div class="num">${avgScore == null ? '–' : avgScore}<small>分</small></div><div class="label">测验平均分</div></div>
        <div class="stat-card"><div class="num" id="ab-n-photos">…</div><div class="label">收藏的照片</div></div>
      </div>
      <div class="card">
        <div class="chip-row" id="ab-filters"></div>
        <div id="ab-wall" class="album-timeline"><div class="chart-empty" style="padding:26px 0;">相册整理中…</div></div>
      </div>
    </div>`);

  main.appendChild(page);

  // 筛选 chips
  const filterBox = page.querySelector('#ab-filters');
  const renderFilters = () => {
    filterBox.innerHTML = FILTERS.map(
      ([key, label]) =>
        `<button class="chip ${albumFilter === key ? 'chip-blue' : 'chip-gray'} ab-filter" data-f="${key}" style="cursor:pointer;">${label}</button>`
    ).join('');
    filterBox.querySelectorAll('.ab-filter').forEach((b) => {
      b.addEventListener('click', () => {
        albumFilter = b.dataset.f;
        renderFilters();
        renderWall();
      });
    });
  };
  renderFilters();

  let photos = [];
  const renderWall = () => {
    const wall = page.querySelector('#ab-wall');
    const moments = deriveMoments(session);
    const kinds = FILTER_KINDS[albumFilter] || null;
    const items = [
      ...moments.filter((m) => !kinds || kinds.includes(m.kind)),
      ...photos
        .filter((p) => !kinds || kinds.includes('photo'))
        .map((p) => ({ kind: 'photo', at: p.created_at || p.createdAt, photo: p }))
    ].sort((a, b) => String(a.at).localeCompare(String(b.at)));

    page.querySelector('#ab-n-moments').textContent = moments.length;
    page.querySelector('#ab-n-photos').textContent = photos.length;

    if (!items.length) {
      wall.innerHTML = `
        <div class="chart-empty" style="padding:26px 0;">
          ${kanshan('sleep', 110)}
          <div>相册还是空的。完成一次测验、写一篇复盘，或者去地图页 📸 打卡一张沙盘，第一页日记就诞生啦。</div>
        </div>`;
      return;
    }

    let lastMonth = '';
    const parts = [];
    items.forEach((it, idx) => {
      const d = new Date(it.at);
      const month = `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
      if (month !== lastMonth) {
        lastMonth = month;
        parts.push(`<div class="album-month">🗓️ ${esc(month)}</div>`);
      }
      parts.push(it.kind === 'photo' ? photoCard(it.photo, idx) : momentCard(it, idx));
    });
    wall.innerHTML = `<div class="album-grid">${parts.join('')}</div>`;

    // 照片交互：放大 + 删除
    wall.querySelectorAll('.polaroid-photo .polaroid-shot').forEach((shot) => {
      shot.addEventListener('click', () => openZoom(shot.querySelector('img')?.src || ''));
    });
    wall.querySelectorAll('.polaroid-del').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!window.confirm('把这张打卡照片从相册撕掉？')) return;
        try {
          await api.albumDelete(btn.dataset.id);
          photos = photos.filter((p) => p.id !== btn.dataset.id);
          renderWall();
          toast('照片已取下', 'ok');
        } catch (err) {
          toast(err.message || '删除失败', 'err');
        }
      });
    });
  };

  const openZoom = (src) => {
    const mask = el(`
      <div class="modal-mask">
        <div class="modal" style="max-width:820px;">
          <div class="modal-head"><b>🗺️ 打卡照片</b><button class="modal-close" title="关闭">✕</button></div>
          <img src="${esc(src)}" style="width:100%;border-radius:10px;" alt="打卡照片" />
        </div>
      </div>`);
    document.body.appendChild(mask);
    mask.querySelector('.modal-close').addEventListener('click', () => mask.remove());
    mask.addEventListener('click', (e) => {
      if (e.target === mask) mask.remove();
    });
  };

  renderWall();
  api
    .albumList()
    .then((out) => {
      photos = out.photos || [];
      renderWall();
    })
    .catch(() => {
      /* 未登录或网络问题：保留里程碑卡片 */
    });
}

/* ---- 拍立得卡片 ---- */

function momentCard(m, idx) {
  const meta = KIND_META[m.kind] || KIND_META.exp;
  const d = new Date(m.at);
  const dateText = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const tilt = ((idx % 5) - 2) * 0.9;
  const mascot = m.kind === 'quiz' && m.score >= 80 ? 'ball' : meta.mascot;
  const scoreHtml =
    m.kind === 'quiz' && m.score != null
      ? `<div class="polaroid-score">${m.score}<small>分</small></div>`
      : '';
  return `
    <div class="polaroid" style="--tilt:${tilt}deg;">
      <div class="polaroid-shot" style="background:${meta.grad};">
        <span class="polaroid-emoji">${meta.icon}</span>
        ${scoreHtml}
        <div class="polaroid-mascot">${kanshan(mascot, 62)}</div>
      </div>
      <div class="polaroid-caption">
        <div class="polaroid-title">${esc(m.title)}</div>
        <div class="polaroid-sub">${esc(m.sub || '')}</div>
        <div class="polaroid-date"><span class="chip ${meta.chip}" style="font-size:11px;">${meta.name}</span> ${dateText}</div>
      </div>
    </div>`;
}

function photoCard(p, idx) {
  const d = new Date(p.created_at || p.createdAt || Date.now());
  const dateText = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const tilt = ((idx % 5) - 2) * 0.9;
  return `
    <div class="polaroid polaroid-photo" style="--tilt:${tilt}deg;">
      <div class="polaroid-shot" title="点击放大">
        <img src="${esc(p.image)}" alt="${esc(p.title || '打卡照片')}" />
      </div>
      <div class="polaroid-caption">
        <div class="polaroid-title">${esc(p.title || '地图打卡')}</div>
        <div class="polaroid-sub">${esc(p.memo || '')}</div>
        <div class="polaroid-date">
          <span class="chip chip-blue" style="font-size:11px;">${esc(p.season ? `${p.season}季打卡` : '我的照片')}</span> ${dateText}
          <button class="polaroid-del" data-id="${esc(p.id)}" title="从相册取下">🗑️</button>
        </div>
      </div>
    </div>`;
}
