// 激励系统·学习地图：three.js 四季黏土微缩沙盘（clay diorama，参照秋日黏土沙盘参考图）
// 木质托盘 + 起伏黏土地形 + 贯穿沙盘的 S 形溪流与木拱桥 + 致密团簇树冠 + 坡屋顶小站屋 + 季节专属装饰；列车模型见 train.js
// 春·花溪（樱花小鸭）｜夏·海滨（椰湾荷塘）｜秋·枫谷（南瓜橡果红叶）｜冬·雪原（雪松雪人暖窗木屋）
// 方位按真实经纬度：路径旋转对齐「起点城市 → 终点城市」的真实地理方向；可拖拽旋转、滚轮缩放；支持季节预览
import { api } from '../api.js';
import { el, esc, kanshan, toast, isCoarse } from '../ui.js';
import { buildClayTrain } from './train.js';
import { isTravelUnlocked, renderTravelCard, travelProgress, openTravelModal } from './travel.js';

const PROVINCES = [
  '北京', '天津', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江', '上海', '江苏', '浙江', '安徽',
  '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '广西', '海南', '重庆', '四川', '贵州',
  '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆', '香港', '澳门', '台湾'
];

const SEASON_ICONS = { 春: '🌸', 夏: '☀️', 秋: '🍂', 冬: '❄️' };
// 阶段状态 → 站牌 / 光环的颜色与文案（与阶段详情页的状态色一致）
const STAGE_STATUS_META = {
  reviewed: { label: '已完成', color: 0x2f9e5f },
  tested: { label: '进行中', color: 0xe8933f },
  learning: { label: '进行中', color: 0xe8933f },
  pending: { label: '待进行', color: 0x9aa5ae }
};
const SEASON_KEYS = ['春', '夏', '秋', '冬'];
let previewSeason = ''; // 季节预览覆盖（空 = 按系统月份自动）

// 托盘尺寸：内衬 234×168，木质围沿外沿 252×182
const PLATE_W = 234;
const PLATE_D = 168;
const TRAY_W = 252;
const TRAY_D = 182;
// 木拱桥拱高曲线：u ∈ [-1, 1] 为沿桥方向的位置
const ARCH_H = 2.4;
const bridgeArch = (u) => 0.9 + ARCH_H * (1 - u * u);
// 沙盘生长：物件离路线每远 1 个场景单位，生长时刻推迟多少（里程 0~1 刻度；100 单位 ≈ 0.6）
const SPREAD = 0.006;
// 长出时的缩放曲线：略微过冲再落回 1，像黏土被捏出来
const popOut = (k) => (k <= 0 ? 0 : k >= 1 ? 1 : 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2);

// 四季场景色板（黏土低饱和暖色系）与装饰开关（按系统月份；可被预览覆盖）
// ramps：树冠色阶 [暗, 中, 亮]，同一棵树的团簇按高低取色，形成参考图里的渐变树冠
function seasonInfo(key) {
  const P = {
    春: {
      key: '春', icon: '🌸', particle: 0xf7b8cc, particleSize: 1.0, particleName: '樱花花瓣飘落',
      skyTop: '#d9eaf2', skyBottom: '#fbf1e3', fog: 0xfbf1e3, hemiGround: 0xa9c98a,
      ground: 0xb4db8a, plaza: 0xd8efb6, barren: 0xd8c69a, dryShrub: 0xa89574, dryRock: 0xbdb19b, path: 0xecdcb2, sleeper: 0xb98a5e, rail: 0x6b5a4e,
      ramps: [
        [0xe98bb0, 0xf4a9c5, 0xf9c9da], [0xf3a9c6, 0xf9c6d8, 0xfcdde7],
        [0x6fae4e, 0x8cc565, 0xa9d680], [0x5f9f49, 0x7ab65a, 0x95c877]
      ],
      blossomChance: 0.45,
      trunk: 0x8a5f43, stationWall: 0xfbf0dc, roof: 0xe58a9c, roofAlt: 0xd9744b,
      done: 0x2f9e5f, todo: 0xdf8f3f, train: 0x5f97c8,
      water: 0x8fd0ee, waterHi: 0xc9ecf8, bank: 0xf0e2b4, stone: 0xc9c2b4,
      river: true, bridge: true, ducks: true, fences: true, tulips: true,
      flowers: [0xf7b8cc, 0xfff3a0, 0xffffff, 0xff9fb8, 0xf9d9a8]
    },
    夏: {
      key: '夏', icon: '☀️', particle: 0xfff2b0, particleSize: 0.75, particleName: '萤光浮动',
      skyTop: '#9fd3f0', skyBottom: '#fbf3e2', fog: 0xfbf3e2, hemiGround: 0x8fbf72,
      ground: 0x8ecb6c, plaza: 0xc6e9a8, barren: 0xd6bf8e, dryShrub: 0xa89574, dryRock: 0xb9ad97, path: 0xead9ae, sleeper: 0xb0804f, rail: 0x6b5a4e,
      ramps: [
        [0x3f8f55, 0x57a868, 0x74bf7d], [0x4f9c4a, 0x6bb35c, 0x8ac873],
        [0x2f7f4f, 0x44966a, 0x5fae7e], [0x5aa850, 0x79bd63, 0x97d07f]
      ],
      trunk: 0x8f6a48, stationWall: 0xfdf3df, roof: 0xd9744b, roofAlt: 0xc9664a,
      done: 0x1f8f6f, todo: 0xe89a3f, train: 0xe8754f,
      water: 0x6cc3e6, waterHi: 0xc2ebf7, bank: 0xf4e8c2, stone: 0xcfc8b8,
      river: true, bridge: true, bay: true, palms: true, lily: true, gulls: true,
      flowers: [0xfff3a0, 0xffffff, 0xff9fb8, 0xf9d268]
    },
    秋: {
      key: '秋', icon: '🍂', particle: 0xe8a84f, particleSize: 1.35, particleName: '落叶纷飞',
      skyTop: '#efdcc0', skyBottom: '#f9ecd7', fog: 0xf9ecd7, hemiGround: 0xc8a878,
      ground: 0xefd5a0, plaza: 0xf8e6bf, barren: 0xcfc0a2, dryShrub: 0x9f8d70, dryRock: 0xb5aa96, path: 0xe0c896, sleeper: 0xa87848, rail: 0x5f5047,
      ramps: [
        [0xc9502e, 0xe2663a, 0xf08a52], [0xe07a2f, 0xf09a3e, 0xf7b855],
        [0xebae2f, 0xf5c443, 0xfad97a], [0xd95b33, 0xe97a3c, 0xf4a05a]
      ],
      trunk: 0x7f5638, stationWall: 0xf8ecd6, roof: 0xd9744b, roofAlt: 0xe08a4c,
      done: 0xbf8f2f, todo: 0x8f9fbf, train: 0xbf5f3f,
      water: 0x8fd0ee, waterHi: 0xcdebf8, bank: 0xf4e5b8, stone: 0xc9c2b4,
      river: true, bridge: true, pumpkins: true, acorns: true, leaves: true, orchard: true, mushrooms: true,
      leafColors: [0xe2663a, 0xf09a3e, 0xd95b33, 0xf5c443]
    },
    冬: {
      key: '冬', icon: '❄️', particle: 0xffffff, particleSize: 1.2, particleName: '雪花纷飞',
      skyTop: '#c9d9ee', skyBottom: '#f9eede', fog: 0xf9eede, hemiGround: 0xb9c9dc,
      ground: 0xf1f5fa, plaza: 0xffffff, barren: 0xcbd4e0, dryShrub: 0xb9c4d1, dryRock: 0xa9b5c4, path: 0xe6edf4, sleeper: 0x9a7658, rail: 0x5f5047,
      ramps: [
        [0xe6eef6, 0xf1f6fa, 0xfbfcfd], [0xdde8f2, 0xe9f1f8, 0xf6f9fc]
      ],
      pine: 0x3e6b52, snow: 0xf7fafd,
      trunk: 0x6b4a35, stationWall: 0xf6efe4, roof: 0xf6f9fc, roofAlt: 0xc9664a,
      done: 0x4f9fbf, todo: 0x9fb4c4, train: 0xbf4f4f,
      water: 0xcfe6f2, waterHi: 0xeaf5fa, bank: 0xe6edf3, stone: 0xd5dce4,
      river: true, bridge: true, frozen: true, snowman: true, cabins: true, drifts: true, fences: true
    }
  };
  return P[key] || P.春;
}

function seasonOf(month) {
  const key = month >= 2 && month <= 4 ? '春' : month >= 5 && month <= 7 ? '夏' : month >= 8 && month <= 10 ? '秋' : '冬';
  return seasonInfo(key);
}

// 各季节路径形状（局部坐标：起点左下 → 终点右上），生成后旋转对齐真实方位并缩放适配台面
function seasonShape(key) {
  const P = {
    春: [[-100, 72], [-48, 48], [0, 72], [48, 44], [92, 66], [105, 18], [70, -30], [105, -72]],
    夏: [[-104, 42], [-58, 62], [-8, 36], [42, 58], [88, 30], [104, -8], [62, -44], [106, -72]],
    秋: [[-96, 70], [-46, 72], [-12, 46], [24, 70], [58, 44], [94, 58], [68, 6], [26, -4], [-14, -26], [30, -46], [78, -40], [104, -70]],
    冬: [[-96, 58], [-52, 30], [-12, 54], [34, 22], [74, 40], [100, 0], [54, -34], [2, -54], [106, -70]]
  };
  return (P[key] || P.春).map(([x, z]) => new THREE.Vector3(x, 1.6, z));
}

// three.js 懒加载（点开地图页才注入）
function ensureThree() {
  if (window.THREE) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/three.min.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error('three.js 加载失败'));
    document.head.appendChild(s);
  });
}

let cleanup = null;

export async function renderMapPage(session, navigate, refresh) {
  const main = document.getElementById('main');
  const hash = location.hash;
  const plan = session?.plan;
  if (!plan) {
    navigate('#/home');
    return;
  }
  if (cleanup) {
    cleanup();
    cleanup = null;
  }

  // 指纹地貌（P1-3）：拉取失败 / 无指纹都回退到 4 格/站进度着色，不白屏不全荒
  let terrainHint = null;
  try {
    const fpOut = await api.myFingerprint();
    terrainHint = fpOut.fingerprintTerrain || null;
  } catch {
    /* 拉取失败按无指纹处理 */
  }
  if (location.hash !== hash) return;

  // 路线按当前阶段过滤与排序：车站以 stageId 对应阶段（阶段增删 / 重排后不再错位）
  const stageIndex = new Map(plan.stages.map((s, i) => [s.id, i]));
  const savedRoute = plan.route || null;
  const seenStageIds = new Set();
  const route = savedRoute
    ? {
        ...savedRoute,
        stations: (savedRoute.stations || [])
          .filter((st) => {
            if (!stageIndex.has(st.stageId) || seenStageIds.has(st.stageId)) return false;
            seenStageIds.add(st.stageId);
            return true;
          })
          .sort((a, b) => (stageIndex.get(a.stageId) ?? 0) - (stageIndex.get(b.stageId) ?? 0))
      }
    : null;
  if (route && route.stations.length !== plan.stages.length) route.needsRefresh = true;
  const completed = route ? route.stations.filter((st) => plan.stages.find((s) => s.id === st.stageId)?.status === 'reviewed').length : 0;
  const month = new Date().getMonth();
  const autoSeason = month >= 2 && month <= 4 ? '春' : month >= 5 && month <= 7 ? '夏' : month >= 8 && month <= 10 ? '秋' : '冬';

  main.innerHTML = '';
  const seasonBtn = (key, label) => `
    <button class="btn season-chip" data-season="${key}" style="padding:3px 12px;font-size:12px;border-radius:999px;${previewSeason === key ? 'background:var(--brand);color:#fff;' : ''}">${label}</button>`;
  const page = el(`
    <div>
      <div class="page-head">
        <h1>🗺️ 学习地图
          <span class="page-actions">
            <span class="chip chip-blue">${esc(plan.title)}</span>
            ${route?.stations.length ? `<span class="chip chip-green">${SEASON_ICONS[autoSeason]} 已完成 ${completed} / ${route.stations.length} 站</span>` : ''}
          </span>
        </h1>
        <p class="page-sub">选择省份，把学习阶段串成火车路线。完成复盘后前进一站，沿途沙盘随进度生长。当前为 ${SEASON_ICONS[autoSeason]} ${autoSeason} 日主题，可拖拽旋转、${isCoarse() ? '双指捏合缩放' : '滚轮缩放'}。</p>
      </div>

      <div class="card">
        <div class="row-between" style="gap:10px;flex-wrap:wrap;">
          <div class="field" style="margin:0;flex:1;min-width:220px;">
            <label for="map-province">省 / 直辖市 / 自治区 / 特别行政区</label>
            <select id="map-province" class="stage-switch" style="width:100%;">
              ${PROVINCES.map((p) => `<option ${route?.province === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </div>
          <button class="btn btn-primary" id="btn-map-gen" style="align-self:flex-end;">${route ? '🔄 重新生成路线' : '🚂 生成我的学习路线'}</button>
        </div>
        <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap;align-items:center;">
          <span style="color:var(--ink-3);font-size:12px;">季节预览：</span>
          ${seasonBtn('', `自动（现居${autoSeason}季）`)}
          ${seasonBtn('春', '🌸 春·花溪')}
          ${seasonBtn('夏', '☀️ 夏·海滨')}
          ${seasonBtn('秋', '🍂 秋·枫谷')}
          ${seasonBtn('冬', '❄️ 冬·雪原')}
          <button class="btn" id="btn-map-replay" title="重新播放小火车开到哪、沙盘长到哪的开场动画" style="padding:3px 12px;font-size:12px;border-radius:999px;">🌱 重播生长</button>
          <button class="btn btn-primary" id="btn-map-shot" style="padding:3px 12px;font-size:12px;border-radius:999px;margin-left:auto;">📸 打卡这一刻</button>
        </div>
        ${route?.intro ? `<div class="stage-milestone" style="margin-top:12px;">🚉 ${esc(route.intro)}</div>` : ''}
        ${route?.needsRefresh ? `<div class="map-stale" id="map-stale">⚠️ 地图路线与当前学习阶段不一致，请重新生成路线。<button class="btn btn-primary btn-sm" id="btn-map-regen">重新生成路线</button></div>` : ''}
        <div id="map-canvas" style="margin:14px auto 0;max-width:940px;"></div>
        <div id="map-caption" class="map-caption" role="status"></div>
        <details class="chart-data">
          <summary>查看学习阶段</summary>
          <ol>${plan.stages.map((s) => `<li><a href="#/learn/${esc(s.id)}">${esc(s.name)}</a></li>`).join('')}</ol>
        </details>
        <div id="map-travel" style="margin-top:12px;"></div>
      </div>
    </div>`);

  main.appendChild(page);

  let travelBusy = false;
  // 重新生成路线（「重新生成路线」与阶段修改后的提示条共用）
  const regenerateRoute = async () => {
    const btn = page.querySelector('#btn-map-gen');
    if (btn.disabled || travelBusy) return;
    btn.disabled = true;
    const canvas = page.querySelector('#map-canvas');
    canvas.innerHTML = '<div class="chart-empty" style="padding:30px 0;">🚂 看山正在把学习阶段铺进路线…（约 10~20 秒）</div>';
    try {
      await api.planRoute(page.querySelector('#map-province').value);
      const latestSession = await refresh();
      if (page.isConnected) await renderMapPage(latestSession, navigate, refresh);
    } catch (err) {
      canvas.innerHTML = `<div class="chart-empty" style="padding:30px 0;">${esc(err.message)}</div>`;
      btn.disabled = false;
    }
  };
  page.querySelector('#btn-map-gen').addEventListener('click', regenerateRoute);
  page.querySelector('#btn-map-regen')?.addEventListener('click', regenerateRoute);

  page.querySelectorAll('.season-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      previewSeason = chip.dataset.season || '';
      page.querySelectorAll('.season-chip').forEach((c) => { c.style.background = ''; c.style.color = ''; });
      if (previewSeason) { chip.style.background = 'var(--primary)'; chip.style.color = '#fff'; }
      if (route?.stations.length) buildScene(page.querySelector('#map-canvas'), route, plan, page, session, previewSeason || undefined, terrainHint);
    });
  });

  // 重播生长：重建场景即重新播放「火车开到哪、沙盘长到哪」的开场动画
  page.querySelector('#btn-map-replay').addEventListener('click', () => {
    if (!route?.stations.length) {
      toast('先生成学习路线，再看沙盘生长吧', 'err');
      return;
    }
    buildScene(page.querySelector('#map-canvas'), route, plan, page, session, previewSeason || undefined, terrainHint);
  });

  // 打卡：把当前沙盘视角拍成照片收进相册（同步渲染一帧再 toDataURL，避免黑屏）
  page.querySelector('#btn-map-shot').addEventListener('click', () => {
    const canvas = page.querySelector('#map-canvas');
    const kit = canvas.__mapKit;
    if (!kit) {
      toast('先生成学习路线，再打卡这一刻吧', 'err');
      return;
    }
    const season = previewSeason ? seasonInfo(previewSeason) : seasonOf(new Date().getMonth());
    kit.renderer.render(kit.world.parent, kit.camera);
    const img = new Image();
    img.onload = () => {
      const off = document.createElement('canvas');
      off.width = 720;
      off.height = Math.round((img.height * 720) / img.width);
      const offCtx = off.getContext('2d');
      offCtx.drawImage(img, 0, 0, off.width, off.height);
      drawGrowthBadge(offCtx, off.width, growthPct(plan, session, route), Math.round(off.width * 0.026));
      openShotDialog(page, route, plan, off.toDataURL('image/jpeg', 0.75), season, completed);
    };
    img.src = kit.renderer.domElement.toDataURL('image/jpeg', 0.9);
  });

  // 毕业旅行攻略：全部阶段复盘完成后，看山把云游路线写成真实可出发的旅行攻略（未完成时可预览）
  const generateTravel = async () => {
    if (travelBusy || !route?.stations.length || page.querySelector('#btn-map-gen').disabled) return;
    travelBusy = true;
    const box = page.querySelector('#map-travel');
    const unlocked = isTravelUnlocked(plan, route);
    const stop = travelProgress(box, route, unlocked);
    try {
      const out = await api.planTravel();
      plan.travel = out.travel; // 同步到页面闭包里的计划对象，后续渲染直接读取
      if (!page.isConnected) return;
      renderTravelCard(box, { plan, route, onGenerate: generateTravel });
      openTravelModal({ plan, route, onGenerate: generateTravel });
      toast(unlocked ? '看山把毕业旅行攻略写好了 🎓' : '毕业旅行攻略预览已生成', 'ok');
    } catch (err) {
      if (!page.isConnected) return;
      renderTravelCard(box, { plan, route, onGenerate: generateTravel });
      toast(err.message || '攻略生成失败，请稍后再试', 'err');
    } finally {
      stop();
      travelBusy = false;
    }
  };

  if (route?.stations.length) {
    buildScene(page.querySelector('#map-canvas'), route, plan, page, session, previewSeason || undefined, terrainHint);
    renderTravelCard(page.querySelector('#map-travel'), { plan, route, onGenerate: generateTravel });
  } else {
    page.querySelector('#map-canvas').innerHTML = `
      <div class="card chart-empty">${kanshan('idle', 100)}<div>选一个省份，看山把你的学习阶段串成一条省内小火车路线。</div></div>`;
  }
}

/* ---- 沙盘生长进度：百分比口径 + 打卡照片角标 ---- */

// 每站 4 格生长进度（各 25%）：开始学习 / 记了笔记 / 完成测验 / 完成复盘。
// 旧口径「完成复盘才算推进一站」要求六步闭环齐备，邀测 20 个阶段无一达成 → 沙盘永远 0%，
// 生长动画与毕业旅行攻略成了不可达内容。复盘是闭环终点：reviewed 的站按满格计。
function stationProgress(plan, session, stageId) {
  const stage = plan.stages.find((s) => s.id === stageId);
  if (!stage) return 0;
  if (stage.status === 'reviewed') return 100;
  let cells = 0;
  if (stage.status && stage.status !== 'pending') cells += 1; // 开始学习
  if (String(session.notes?.[stageId]?.raw || '').trim()) cells += 1; // 记了笔记
  if ((session.quizzes || []).some((q) => q.stageId === stageId && q.status === 'graded' && q.result)) cells += 1; // 完成测验
  return cells * 25;
}

// 生长百分比按当前计划的阶段数计算，旧路线缺失的阶段暂不计分。
function growthPct(plan, session, route) {
  const stations = route.stations || [];
  if (!stations.length) return 0;
  const sum = stations.reduce((a, st) => a + stationProgress(plan, session, st.stageId), 0);
  const total = plan.stages.length;
  return sum === total * 100 ? 100 : Math.min(99, Math.round(sum / total));
}

// 站点着色：按 4 格进度取状态色（≥50% 已测验橙、≥25% 进行中橙、0% 保持待进行灰、满格/复盘绿）
function stationGrowthMeta(stage, progress) {
  if (stage?.status === 'reviewed' || progress >= 100) return STAGE_STATUS_META.reviewed;
  if (progress >= 50) return STAGE_STATUS_META.tested;
  if (progress >= 25) return STAGE_STATUS_META.learning;
  return STAGE_STATUS_META[stage?.status] || STAGE_STATUS_META.pending;
}

// 在打卡照片左上角画一枚「🌱 沙盘生长 xx%」胶囊 + 进度条（与沙盘上的进度卡同一口径）
function drawGrowthBadge(ctx, w, pct, fs) {
  const label = '🌱 沙盘生长 ' + pct + '%';
  const rr = (x, y, bw, bh, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + bw, y, x + bw, y + bh, r);
    ctx.arcTo(x + bw, y + bh, x, y + bh, r);
    ctx.arcTo(x, y + bh, x, y, r);
    ctx.arcTo(x, y, x + bw, y, r);
    ctx.closePath();
  };
  ctx.save();
  ctx.font = 'bold ' + fs + 'px "Microsoft YaHei", sans-serif';
  const pad = Math.round(fs * 0.7);
  const bw = Math.ceil(ctx.measureText(label).width) + fs * 1.6;
  const bh = fs * 1.9;
  ctx.fillStyle = 'rgba(255,248,236,0.92)';
  rr(pad, pad, bw, bh, bh / 2);
  ctx.fill();
  ctx.fillStyle = '#5a3e2b';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, pad + fs * 0.8, pad + bh / 2 + 1);
  const barH = Math.max(3, Math.round(fs * 0.35));
  const by = pad + bh + fs * 0.35;
  ctx.fillStyle = 'rgba(90,62,43,0.16)';
  rr(pad, by, bw, barH, barH / 2);
  ctx.fill();
  ctx.fillStyle = pct >= 100 ? '#3f9a4f' : '#6cbf5a';
  rr(pad, by, Math.max(barH, (bw * pct) / 100), barH, barH / 2);
  ctx.fill();
  ctx.restore();
}

// 地貌挂牌（P1-3 指纹地貌专用）：「🌾 已开垦 · 领域」「🌫 雾区 · 领域」的小木牌
function makeZoneSprite(text) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const ctx = c.getContext('2d');
  const label = text.length > 20 ? `${text.slice(0, 19)}…` : text;
  ctx.fillStyle = 'rgba(255, 248, 235, 0.9)';
  ctx.shadowColor = 'rgba(90, 60, 30, 0.28)';
  ctx.shadowBlur = 12;
  ctx.beginPath();
  const r = 26;
  ctx.moveTo(r, 0);
  ctx.arcTo(c.width, 0, c.width, c.height, r);
  ctx.arcTo(c.width, c.height, 0, c.height, r);
  ctx.arcTo(0, c.height, 0, 0, r);
  ctx.arcTo(0, 0, c.width, 0, r);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#5a3e2b';
  ctx.font = 'bold 36px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, c.width / 2, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  tex.encoding = THREE.sRGBEncoding;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
}

// 掌握度环（站台卡用，数据已有：阶段知识点 mastery 均值）
function masteryRing(pct) {
  const r = 15;
  const c = 2 * Math.PI * r;
  const filled = ((Math.max(0, Math.min(100, pct)) / 100) * c).toFixed(1);
  return `<svg width="42" height="42" viewBox="0 0 40 40" aria-label="掌握度 ${pct}%">
    <circle cx="20" cy="20" r="${r}" fill="none" stroke="rgba(90,62,43,0.15)" stroke-width="4" />
    <circle cx="20" cy="20" r="${r}" fill="none" stroke="#2f9e5f" stroke-width="4" stroke-linecap="round"
      stroke-dasharray="${filled} ${c.toFixed(1)}" transform="rotate(-90 20 20)" />
    <text x="20" y="24" text-anchor="middle" font-size="10" font-weight="bold" fill="#5a3e2b">${pct}%</text>
  </svg>`;
}

/* ================= three.js 场景构建 ================= */

// 确定性伪随机（同一省份每次渲染布局一致）
function seededRand(seedStr) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i += 1) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// 天空渐变（canvas 竖向渐变贴图作为场景背景）
function skyTexture(top, bottom) {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 512;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 2, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding;
  return tex;
}

/* ---- 黏土材质与几何复用 ---- */

let matCache = new Map();
// 单位几何体在 three.js 懒加载完成后的 buildScene 里初始化（模块顶层不能触碰 THREE）
let U_SPHERE = null;
let U_BOX = null;
let U_CYL = null;
let LOBE_GEO = null;
let LEAF_GEO = null;
function ensureUnitGeos() {
  if (U_SPHERE) return;
  U_SPHERE = new THREE.SphereGeometry(1, 16, 12);
  U_BOX = new THREE.BoxGeometry(1, 1, 1);
  U_CYL = new THREE.CylinderGeometry(1, 1, 1, 16);
  LOBE_GEO = new THREE.SphereGeometry(1, 12, 10); // 树冠团簇 / 小件专用（面数低，可上千个实例）
  LEAF_GEO = mapleLeafGeometry();
}

// 渲染器开启 sRGB 输出：材质颜色先由 sRGB 转线性，成品才不会发白
const col = (hex) => new THREE.Color(hex).convertSRGBToLinear();

function clay(color, opt = {}) {
  const key = `${color}|${opt.rough ?? 0.95}|${opt.op ?? 1}|${opt.emissive || 0}|${opt.emissiveIntensity ?? 0.9}|${opt.vc ? 1 : 0}`;
  if (!matCache.has(key)) {
    matCache.set(key, new THREE.MeshStandardMaterial({
      color: col(color),
      roughness: opt.rough ?? 0.95,
      metalness: 0,
      transparent: (opt.op ?? 1) < 1,
      opacity: opt.op ?? 1,
      emissive: opt.emissive ? col(opt.emissive) : 0x000000,
      emissiveIntensity: opt.emissiveIntensity ?? 0.9,
      vertexColors: Boolean(opt.vc)
    }));
  }
  return matCache.get(key);
}

// 快捷造网格：mesh(geo, mat, x, y, z, sx, sy, sz, ry) —— 尺寸按单位几何缩放
function m(geo, mat, x, y, z, sx = 1, sy = sx, sz = sx, ry = 0) {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.rotation.y = ry;
  return mesh;
}

// 实例化批次：同一种几何按颜色归并成一个 InstancedMesh（上千个团簇 / 小件只占几十个 draw call）。
// 设了 gOf 之后批次参与「沙盘生长」：每个实例按位置记下（路线里程 t，到路线距离 d），由 setProgress 控制长出 / 隐藏
class Inst {
  constructor(geo, cast = true, opt = {}) {
    this.geo = geo;
    this.cast = cast;
    this.reverse = Boolean(opt.reverse); // 反向批次：长草时消失（荒漠里的枯树、碎石）
    this.gOf = null;
    this.byColor = new Map();
    this.items = [];
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._e = new THREE.Euler();
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
  }
  add(color, x, y, z, sx = 1, sy = sx, sz = sx, ry = 0, rx = 0, rz = 0) {
    this._e.set(rx, ry, rz);
    this._q.setFromEuler(this._e);
    this._p.set(x, y, z);
    this._s.set(sx, sy, sz);
    this._m.compose(this._p, this._q, this._s);
    if (!this.byColor.has(color)) this.byColor.set(color, []);
    const spot = this.gOf ? this.gOf(x, z) : null;
    this.byColor.get(color).push({ mt: this._m.clone(), t: spot ? spot.t : 0, d: spot ? spot.d : 0 });
  }
  build(parent) {
    const grow = Boolean(this.gOf);
    for (const [color, list] of this.byColor) {
      const im = new THREE.InstancedMesh(this.geo, clay(color), list.length);
      list.forEach((it, i) => {
        const shown = !grow || this.reverse;
        im.setMatrixAt(i, shown ? it.mt : this._zero);
        this.items.push({ im, i, mt: it.mt, t: it.t, d: it.d, s: shown ? 1 : 0 });
      });
      im.castShadow = this.cast;
      im.receiveShadow = true;
      im.frustumCulled = false;
      im.instanceMatrix.needsUpdate = true;
      parent.add(im);
    }
  }
  // pos = 小火车里程（0~1），ripple = 已向外扩散的距离（换成里程刻度）
  setProgress(pos, ripple) {
    if (!this.gOf) return;
    const touched = new Set();
    for (const it of this.items) {
      const k = clamp(Math.min(pos - it.t, ripple - SPREAD * it.d) / 0.05, 0, 1);
      const s = this.reverse ? 1 - k : popOut(k);
      if (s === it.s) continue;
      it.s = s;
      it.im.setMatrixAt(it.i, s <= 0.001 ? this._zero : s >= 0.999 ? it.mt : this._scaled(it.mt, s));
      touched.add(it.im);
    }
    touched.forEach((im) => { im.instanceMatrix.needsUpdate = true; });
  }
  _scaled(mt, s) {
    mt.decompose(this._p, this._q, this._s);
    this._s.multiplyScalar(s);
    return this._m.compose(this._p, this._q, this._s);
  }
}

function roundedRectShape(w, d, r) {
  const shape = new THREE.Shape();
  const x = -w / 2;
  const y = -d / 2;
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + r);
  shape.lineTo(x + w, y + d - r);
  shape.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  shape.lineTo(x + r, y + d);
  shape.quadraticCurveTo(x, y + d, x, y + d - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  return shape;
}

// 三角截面棱柱（坡屋顶）
function gableRoof(halfW, h, depth, color) {
  const shape = new THREE.Shape();
  shape.moveTo(-halfW, 0);
  shape.lineTo(halfW, 0);
  shape.lineTo(0, h);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSize: 0.3, bevelThickness: 0.28, bevelSegments: 2
  });
  const mesh = new THREE.Mesh(geo, clay(color, { rough: 0.9 }));
  mesh.position.z = -depth / 2;
  mesh.castShadow = true;
  return mesh;
}

// 枫叶：五角星形薄片 + 短叶柄（两个拉伸几何手动拼接成单个几何，才能走实例化批次）
function mergeGeos(a, b) {
  const geo = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const aa = a.attributes[name];
    const bb = b.attributes[name];
    if (!aa) continue;
    const out = new Float32Array(aa.array.length + (bb ? bb.array.length : 0));
    out.set(aa.array, 0);
    if (bb) out.set(bb.array, aa.array.length);
    geo.setAttribute(name, new THREE.BufferAttribute(out, aa.itemSize));
  }
  return geo;
}

function mapleLeafGeometry() {
  const s = new THREE.Shape();
  const n = 10;
  for (let i = 0; i < n; i += 1) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? 1 : 0.44;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) s.moveTo(px, py); else s.lineTo(px, py);
  }
  s.closePath();
  const stem = new THREE.Shape();
  stem.moveTo(-0.08, -0.4);
  stem.lineTo(0.08, -0.4);
  stem.lineTo(0.08, -1.45);
  stem.lineTo(-0.08, -1.45);
  stem.closePath();
  const opt = { depth: 0.07, bevelEnabled: false };
  const geo = mergeGeos(new THREE.ExtrudeGeometry(s, opt), new THREE.ExtrudeGeometry(stem, opt));
  geo.rotateX(-Math.PI / 2);
  return geo;
}

// 沿曲线的扁平带子（小径 / 河道），高度逐点跟随地形
function routeRibbon(curve, width, color, yFn, opt = {}) {
  const N = opt.segments ?? 220;
  const pts = curve.getPoints(N);
  const pos = [];
  const idx = [];
  for (let i = 0; i <= N; i += 1) {
    const nxt = pts[Math.min(i + 1, N)];
    const prv = pts[Math.max(i - 1, 0)];
    const tan = nxt.clone().sub(prv).normalize();
    const sx = tan.z * (width / 2);
    const sz = -tan.x * (width / 2);
    const y = yFn(pts[i].x, pts[i].z);
    pos.push(pts[i].x - sx, y, pts[i].z - sz, pts[i].x + sx, y, pts[i].z + sz);
  }
  for (let i = 0; i < N; i += 1) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: col(color), roughness: opt.rough ?? 0.95, metalness: 0, side: THREE.DoubleSide,
    transparent: (opt.op ?? 1) < 1, opacity: opt.op ?? 1
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

// 平行偏移曲线（铁轨左右股）
function offsetCurve(curve, off) {
  const src = curve.getPoints(120);
  const pts = src.map((p, i) => {
    const nxt = src[Math.min(i + 1, src.length - 1)];
    const prv = src[Math.max(i - 1, 0)];
    const tan = nxt.clone().sub(prv).normalize();
    return new THREE.Vector3(p.x + tan.z * off, 1.6, p.z - tan.x * off);
  });
  return new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.35);
}

// 点到折线的最短距离
function distToPolyline(x, z, pts) {
  let d2 = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const dx = pts[i].x - x;
    const dz = pts[i].z - z;
    const v = dx * dx + dz * dz;
    if (v < d2) d2 = v;
  }
  return Math.sqrt(d2);
}

/* ---- 托盘与地形 ---- */

// 木质托盘：厚侧壁（下沉到台面以下）+ 上凸的圆润围沿；顶面留给地形层
function buildTray(world, season) {
  const baseGeo = new THREE.ExtrudeGeometry(roundedRectShape(TRAY_W, TRAY_D, 28), {
    depth: 9, bevelEnabled: true, bevelSize: 1.5, bevelThickness: 1.3, bevelSegments: 4, curveSegments: 28
  });
  const base = new THREE.Mesh(baseGeo, clay(0xa9714a, { rough: 0.9 }));
  base.rotation.x = -Math.PI / 2;
  base.position.y = -11.6; // 含上下倒角共 11.6 高，顶面对齐 y=0
  base.castShadow = true;
  base.receiveShadow = true;

  const outer = roundedRectShape(TRAY_W, TRAY_D, 28);
  outer.holes.push(roundedRectShape(TRAY_W - 20, TRAY_D - 20, 20));
  const rimGeo = new THREE.ExtrudeGeometry(outer, {
    depth: 4.6, bevelEnabled: true, bevelSize: 1.3, bevelThickness: 1.1, bevelSegments: 4, curveSegments: 28
  });
  const rim = new THREE.Mesh(rimGeo, clay(0xcf9463, { rough: 0.82 }));
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = -1.0;
  rim.castShadow = true;
  rim.receiveShadow = true;
  world.add(base, rim);
  return season;
}

// 起伏的黏土地形：若干高斯丘陵叠加，在围沿、溪流、站点、海湾附近平滑压平。
// 返回解析高度函数（所有物件都踩在它上面）与地形网格；每个顶点记下生长时刻，荒漠 → 生长靠顶点色渐变
// zones（P1-3 指纹地貌，可选）：grown 农田块预先开垦、fog 雾区罩雾色；空数组 = 纯进度着色
function makeTerrain(season, rand, riverZone, flatZones, gOf, zones = { grown: [], fog: [] }) {
  const hills = [];
  // 后半区三座大丘陵（参考图的远山），前区几座小丘
  for (let i = 0; i < 3; i += 1) {
    hills.push({ cx: (rand() - 0.5) * 140, cz: -40 - rand() * 24, rx: 48 + rand() * 18, rz: 30 + rand() * 14, a: 8 + rand() * 5 });
  }
  for (let i = 0; i < 4; i += 1) {
    hills.push({ cx: (rand() - 0.5) * 180, cz: (rand() - 0.5) * 110, rx: 24 + rand() * 16, rz: 18 + rand() * 12, a: 3 + rand() * 3.5 });
  }
  const riverDist = riverZone ? (x, z) => distToPolyline(x, z, riverZone.pts) : null;

  function height(x, z) {
    let h = 0;
    for (let i = 0; i < hills.length; i += 1) {
      const k = hills[i];
      const dx = (x - k.cx) / k.rx;
      const dz = (z - k.cz) / k.rz;
      h += k.a * Math.exp(-(dx * dx + dz * dz));
    }
    if (h < 0.02) return 0;
    let mask = smoothstep(0, 18, PLATE_W / 2 - Math.abs(x)) * smoothstep(0, 18, PLATE_D / 2 - Math.abs(z));
    if (riverDist) mask *= smoothstep(riverZone.r0, riverZone.r1, riverDist(x, z));
    for (let i = 0; i < flatZones.length; i += 1) {
      const f = flatZones[i];
      mask *= smoothstep(f.r0, f.r1, Math.hypot(x - f.x, z - f.z));
    }
    return h * mask;
  }

  const geo = new THREE.PlaneGeometry(PLATE_W + 8, PLATE_D + 8, 100, 72);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const count = pos.count;
  const tint = new Float32Array(count);
  const tArr = new Float32Array(count);
  const dArr = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, height(x, z));
    // 黏土表面的细微明暗斑（顶点色），避免大面纯色发平
    tint[i] = 0.955 + 0.075 * (0.5 + 0.5 * Math.sin(x * 0.37 + z * 0.21) * Math.cos(x * 0.13 - z * 0.33));
    const spot = gOf(x, z);
    tArr[i] = spot.t;
    dArr[i] = spot.d;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, clay(0xffffff, { rough: 1, vc: true })); // 颜色全部放在顶点色里
  mesh.position.y = 0.04;
  mesh.receiveShadow = true;
  const terrain = {
    height, mesh, geo, tint, tArr, dArr,
    barren: col(season.barren),
    grown: col(season.ground),
    fogColor: col(season.frozen ? 0xd9e4f0 : 0xc3d2e2),
    zones
  };
  paintTerrain(terrain, 0, 0);
  return terrain;
}

// 地面着色：小火车到过（里程）且涟漪已扩散到（距离）的顶点，从荒漠色过渡到季节色；
// 指纹地貌（P1-3）：农田块不依赖火车里程直接按季节色显示，雾区在最上层罩一层雾色
function paintTerrain(terrain, pos, ripple) {
  const attr = terrain.geo.attributes.color;
  const arr = attr.array;
  const b = terrain.barren;
  const g = terrain.grown;
  const fc = terrain.fogColor;
  const zGrown = terrain.zones?.grown || [];
  const zFog = terrain.zones?.fog || [];
  const posAttr = terrain.geo.attributes.position;
  for (let i = 0; i < terrain.tint.length; i += 1) {
    let k = smoothstep(0, 0.08, Math.min(pos - terrain.tArr[i], ripple - SPREAD * terrain.dArr[i]));
    let fk = 0;
    if (zGrown.length || zFog.length) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);
      for (const zn of zGrown) {
        const d = Math.hypot(x - zn.x, z - zn.z);
        if (d < zn.r) k = Math.max(k, 1 - smoothstep(zn.r * 0.5, zn.r, d));
      }
      for (const zn of zFog) {
        const d = Math.hypot(x - zn.x, z - zn.z);
        if (d < zn.r) fk = Math.max(fk, 1 - smoothstep(zn.r * 0.5, zn.r, d));
      }
    }
    const tint = terrain.tint[i];
    let r = tint * (b.r + (g.r - b.r) * k);
    let gg = tint * (b.g + (g.g - b.g) * k);
    let bb = tint * (b.b + (g.b - b.b) * k);
    if (fk > 0) {
      r += (fc.r - r) * fk;
      gg += (fc.g - gg) * fk;
      bb += (fc.b - bb) * fk;
    }
    arr[i * 3] = r;
    arr[i * 3 + 1] = gg;
    arr[i * 3 + 2] = bb;
  }
  attr.needsUpdate = true;
}

/* ---- 轨道：路基 + 枕木 + 双轨（小火车跑在上面） ---- */

function buildTrack(world, curve, season, trackY) {
  world.add(routeRibbon(curve, 6.6, season.path, (x, z) => trackY(x, z) - 0.02, { rough: 1 }));
  const sleeperBat = new Inst(U_BOX, false);
  const len = curve.getLength();
  const n = Math.max(20, Math.floor(len / 2.3));
  for (let i = 0; i <= n; i += 1) {
    const t = i / n;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    sleeperBat.add(season.sleeper, p.x, trackY(p.x, p.z) + 0.1, p.z, 4.8, 0.3, 1.15, Math.atan2(tan.x, tan.z));
  }
  sleeperBat.build(world);
  for (const off of [-1.6, 1.6]) {
    const rail = offsetCurve(curve, off);
    world.add(routeRibbon(rail, 0.5, season.rail, (x, z) => trackY(x, z) + 0.34, { rough: 0.55, segments: 160 }));
  }
}

/* ---- 溪流与拱桥 ---- */

// 候选 S 形溪流：沿 z 或 x 轴贯穿沙盘、横向摆动；挑「与路线恰有一处交叉、离站点最远」的一条
function chooseRiver(season, curve, stationPts, rand) {
  const routePts = curve.getPoints(120);
  const halfBank = 7.4;
  let best = null;
  let bestScore = -Infinity;
  for (const axis of ['z', 'x']) {
    for (const x0 of [-36, 0, 36]) {
      for (const f of [0.85, 1.2]) {
        for (const ph of [0, Math.PI]) {
          const amp = f > 1 ? 30 : 24;
          const pts = [];
          const N = 16;
          for (let i = 0; i <= N; i += 1) {
            const t = i / N;
            const w = Math.sin(t * Math.PI * 2 * f + ph) * amp;
            if (axis === 'z') pts.push(new THREE.Vector3(x0 + w, 0, -PLATE_D / 2 + PLATE_D * t));
            else pts.push(new THREE.Vector3(-PLATE_W / 2 + PLATE_W * t, 0, x0 + w));
          }
          const c = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.4);
          const cp = c.getPoints(80);
          let crossings = 0;
          let inside = false;
          for (let i = 0; i < routePts.length; i += 1) {
            const near = distToPolyline(routePts[i].x, routePts[i].z, cp) < halfBank + 1.5;
            if (near && !inside) crossings += 1;
            inside = near;
          }
          let stationGap = Infinity;
          for (const s of stationPts) stationGap = Math.min(stationGap, distToPolyline(s.x, s.z, cp));
          if (crossings > 2) continue;
          const score = -Math.abs(crossings - 1) * 10 + Math.min(stationGap, 60) * 0.3 + rand() * 2;
          if (score > bestScore) {
            bestScore = score;
            best = { curve: c, axis, crossings };
          }
        }
      }
    }
  }
  if (!best) return null;
  return { curve: best.curve, pts: best.curve.getPoints(90), halfWater: 4.6, halfBank, axis: best.axis };
}

// 路线与溪流的交叉处（连续落入河道的采样段）→ 拱桥位置与朝向
function findCrossings(curve, river) {
  const rp = curve.getPoints(160);
  const runs = [];
  let start = -1;
  for (let i = 0; i <= rp.length; i += 1) {
    const near = i < rp.length && distToPolyline(rp[i].x, rp[i].z, river.pts) < river.halfBank + 1.5;
    if (near && start < 0) start = i;
    if (!near && start >= 0) {
      if (i - start >= 3) runs.push([start, i - 1]);
      start = -1;
    }
  }
  return runs.map(([a, b]) => {
    const t = (a + b) / 2 / (rp.length - 1);
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    return { p, yaw: Math.atan2(tan.x, tan.z), half: river.halfBank + 3.2 };
  });
}

// 桥面抬升量：路线进入桥跨后按拱形抬高（轨道、小火车都跟着上桥）
function liftAt(crossings, x, z) {
  let lift = 0;
  for (const c of crossings) {
    const u = Math.hypot(x - c.p.x, z - c.p.z) / c.half;
    if (u < 1) lift += bridgeArch(u) + 0.3;
  }
  return lift;
}

// 木拱桥：拱形桥板 + 两侧立柱与扶手（扶手沿柱顶连成圆管）
function addBridge(world, c, y0) {
  const g = new THREE.Group();
  const L = c.half * 2;
  const Wd = 8;
  const wood = clay(0xa97a52, { rough: 0.92 });
  const woodD = clay(0x8a6242, { rough: 0.92 });
  const n = Math.max(8, Math.round(L / 1.5));
  for (let i = 0; i <= n; i += 1) {
    const u = -1 + (2 * i) / n;
    const z = (u * L) / 2;
    const y = bridgeArch(u);
    const slope = (-2 * ARCH_H * u) / (L / 2);
    const plank = m(U_BOX, i % 2 ? wood : woodD, 0, y, z, Wd, 0.45, 1.46);
    plank.rotation.x = -Math.atan(slope);
    plank.castShadow = true;
    g.add(plank);
  }
  for (const sx of [-1, 1]) {
    const tops = [];
    const mids = [];
    for (let i = 0; i <= 4; i += 1) {
      const u = -1 + i / 2;
      const z = (u * L) / 2;
      const y = bridgeArch(u);
      const px = sx * (Wd / 2 - 0.45);
      const post = m(U_CYL, wood, px, y + 1.35, z, 0.24, 2.7, 0.24);
      post.castShadow = true;
      g.add(post, m(U_SPHERE, wood, px, y + 2.8, z, 0.36));
      tops.push(new THREE.Vector3(px, y + 2.55, z));
      mids.push(new THREE.Vector3(px, y + 1.35, z));
    }
    g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(tops), 24, 0.2, 6), woodD));
    g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(mids), 24, 0.16, 6), woodD));
  }
  g.position.set(c.p.x, y0, c.p.z);
  g.rotation.y = c.yaw;
  world.add(g);
}

// 铺溪流：沙岸 + 水面 + 中央浅色水纹，两岸点缀卵石；冬结冰加雪块
function buildRiver(world, river, season, groundY, rand) {
  const c = river.curve;
  const yBank = (x, z) => groundY(x, z) + 0.1;
  world.add(routeRibbon(c, river.halfBank * 2, season.bank, yBank, { rough: 1 }));
  world.add(routeRibbon(c, river.halfWater * 2, season.water, (x, z) => groundY(x, z) + 0.24, { rough: season.frozen ? 0.35 : 0.3 }));
  world.add(routeRibbon(c, 2.2, season.waterHi, (x, z) => groundY(x, z) + 0.3, { rough: season.frozen ? 0.4 : 0.3, op: 0.85 }));
  const stoneBat = new Inst(LOBE_GEO, false);
  for (let i = 1; i < 22; i += 1) {
    const t = i / 22;
    const p = c.getPointAt(t);
    const tan = c.getTangentAt(t);
    const side = i % 2 ? 1 : -1;
    const off = river.halfBank + 0.9 + rand() * 1.2;
    const x = p.x + tan.z * off * side;
    const z = p.z - tan.x * off * side;
    const s = 0.8 + rand() * 0.9;
    stoneBat.add(season.stone, x, groundY(x, z) + 0.35 * s, z, s, s * 0.62, s * 0.85, rand() * Math.PI);
  }
  if (season.frozen) {
    for (let i = 0; i < 14; i += 1) {
      const p = c.getPointAt(0.04 + (i / 14) * 0.92);
      stoneBat.add(0xf7fafd, p.x + (rand() - 0.5) * 3, 0.72, p.z + (rand() - 0.5) * 3, 1.2 + rand() * 0.8, 0.4, 0.9 + rand() * 0.5, rand() * Math.PI);
    }
  }
  stoneBat.build(world);
}

/* ---- 黏土树 ---- */

// 团簇树冠树：短粗树干分叉，树冠由二十来个小团簇沿球面密排而成（斐波那契分布），
// 颜色按高低在色阶 ramp 里取——顶部偏亮、底部偏暗，形成参考图里的渐变致密树冠
function addLeafTree(lobeBat, x, z, y, s, ramp, trunkColor, rand, opt = {}) {
  const g = new THREE.Group();
  const trunkH = (6.4 + rand() * 1.8) * s;
  const lean = (rand() - 0.5) * 0.16;
  const trunkMat = clay(trunkColor, { rough: 1 });
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.48 * s, 0.86 * s, trunkH, 10), trunkMat);
  trunk.position.set(0, trunkH / 2 - 0.4, 0);
  trunk.rotation.z = lean;
  trunk.castShadow = true;
  g.add(trunk);
  const R = (4.6 + rand() * 1.3) * s * (opt.sparse ? 0.86 : 1);
  const topY = trunkH - 0.4 + R * 0.6;
  const topX = -lean * trunkH * 0.5;
  // 两根分叉伸进树冠
  for (const dir of [-1, 1]) {
    const br = new THREE.Mesh(new THREE.CylinderGeometry(0.2 * s, 0.34 * s, R * 0.9, 8), trunkMat);
    br.position.set(topX + dir * R * 0.22, trunkH - 0.4 + R * 0.3, 0);
    br.rotation.z = -dir * 0.62;
    g.add(br);
  }
  // 团簇数量随树冠表面积增长，单个团簇大小基本不变——大树冠依然致密
  const N = opt.sparse ? 11 : clamp(Math.round(20 * (R / 5.5) ** 2), 16, 44);
  const golden = Math.PI * (1 + Math.sqrt(5));
  for (let i = 0; i < N; i += 1) {
    const yy = 1 - (2 * (i + 0.5)) / N;
    const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
    const th = golden * i;
    const dx = Math.cos(th) * rr;
    const dz = Math.sin(th) * rr;
    const lr = R * (0.33 + rand() * 0.06);
    const px = topX + dx * R * 0.68;
    const py = topY + yy * R * 0.66;
    const pz = dz * R * 0.68;
    const shade = clamp(Math.floor((yy * 0.5 + 0.5) * ramp.length + (rand() - 0.5) * 1.3), 0, ramp.length - 1);
    lobeBat.add(ramp[shade], x + px, y + py, z + pz, lr * (0.95 + rand() * 0.1), lr * (0.9 + rand() * 0.1), lr * (0.95 + rand() * 0.1), rand() * Math.PI);
    if (opt.snowCaps && rand() < 0.7) {
      lobeBat.add(0xf7fafd, x + px, y + py + lr * 0.42, z + pz, lr * 0.8, lr * 0.36, lr * 0.8, rand() * Math.PI);
    }
    if (opt.fruits && rand() < 0.55) {
      lobeBat.add(0xd9453b, x + px + dx * lr * 0.75, y + py + (rand() - 0.5) * lr, z + pz + dz * lr * 0.75, 0.42 * s);
    }
  }
  // 内部填充团簇，防止树冠露出缝隙
  for (let i = 0; i < 3; i += 1) {
    lobeBat.add(ramp[0], x + topX + (rand() - 0.5) * R * 0.5, y + topY + (rand() - 0.5) * R * 0.5, z + (rand() - 0.5) * R * 0.5, R * 0.4, R * 0.38, R * 0.4, rand() * Math.PI);
  }
  g.position.set(x, y, z);
  g.rotation.y = rand() * Math.PI * 2;
  opt.trunks.add(g);
}

// 积雪松树：三层压扁球体塔 + 白雪盖（团簇走实例化批次）
function addPineTree(lobeBat, trunks, x, z, y, s, rand, pineColor) {
  const trunk = m(U_CYL, clay(0x5a4033, { rough: 1 }), x, y + 1.4 * s, z, 0.42 * s, 2.8 * s, 0.42 * s);
  trunk.castShadow = true;
  trunks.add(trunk);
  const tiers = [[2.9, 2.6], [2.2, 4.6], [1.5, 6.2]];
  tiers.forEach(([r, ty]) => {
    lobeBat.add(pineColor, x, y + ty * s, z, r * s, r * 0.7 * s, r * s, rand() * Math.PI);
    lobeBat.add(0xf7fafd, x, y + (ty + r * 0.42) * s, z, r * 0.82 * s, r * 0.34 * s, r * 0.82 * s, rand() * Math.PI);
  });
}

// 椰树：弯干 + 放射状叶片 + 椰果（海滨）
function addPalmTree(world, x, z, y, s, rand) {
  const g = new THREE.Group();
  const trunkMat = clay(0xa8825f, { rough: 1 });
  let px = 0;
  for (let k = 0; k < 5; k += 1) {
    const seg = m(U_CYL, trunkMat, px, 1.5 + k * 2.4, 0, (0.55 - k * 0.06) * s, 2.6, (0.55 - k * 0.06) * s);
    seg.rotation.z = -0.14;
    if (k === 0) seg.castShadow = true;
    g.add(seg);
    px += 0.42 * s;
  }
  const topY = 12.4 * s;
  for (let f = 0; f < 7; f += 1) {
    const frondGrp = new THREE.Group();
    frondGrp.position.set(px, topY, 0);
    frondGrp.rotation.y = (f / 7) * Math.PI * 2 + rand();
    const frond = m(U_SPHERE, clay(0x4f9f4f, { rough: 0.95 }), 2.5 * s, 0, 0, 2.7 * s, 0.38 * s, 1.0 * s);
    frond.rotation.z = -0.55;
    frond.castShadow = true;
    frondGrp.add(frond);
    g.add(frondGrp);
  }
  for (let c = 0; c < 3; c += 1) {
    const a = (c / 3) * Math.PI * 2;
    g.add(m(U_SPHERE, clay(0x7a5638, { rough: 1 }), px + Math.cos(a) * 0.7 * s, topY - 0.5 * s, Math.sin(a) * 0.7 * s, 0.5 * s));
  }
  g.position.set(x, y, z);
  g.rotation.y = rand() * Math.PI * 2;
  world.add(g);
  return g;
}

// 枯树（荒漠装饰，长草时消失）：光秃秃的树干 + 三根枯枝
function addDeadTree(world, x, z, y, s, rand, color) {
  const g = new THREE.Group();
  const mat = clay(color, { rough: 1 });
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.3 * s, 0.62 * s, 6.5 * s, 8), mat);
  trunk.position.y = 3.2 * s;
  trunk.castShadow = true;
  g.add(trunk);
  for (let i = 0; i < 3; i += 1) {
    const br = new THREE.Mesh(new THREE.CylinderGeometry(0.08 * s, 0.2 * s, 3.4 * s, 6), mat);
    const a = rand() * Math.PI * 2;
    br.position.set(Math.cos(a) * 0.9 * s, (4.4 + i * 0.7) * s, Math.sin(a) * 0.9 * s);
    br.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
    g.add(br);
  }
  g.position.set(x, y, z);
  g.rotation.y = rand() * Math.PI * 2;
  world.add(g);
  return g;
}

/* ---- 站点小屋：小广场 + 坡顶黏土屋（暖窗 / 拱门 / 烟囱）+ 站号牌 ---- */

function signNumberTexture(no) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 86px "Microsoft YaHei", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(no), 64, 70);
  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding;
  return tex;
}

function addStationHouse(world, p, y, statusColor, season, rand, smokeOut, no) {
  const g = new THREE.Group();
  // 小广场：压平的椭圆台，房屋与站牌立在上面
  const plaza = m(U_CYL, clay(season.plaza, { rough: 1 }), 0, 0.15, 0, 10.6, 0.9, 8.8);
  plaza.receiveShadow = true;
  g.add(plaza);
  // 屋身 + 出檐坡屋顶（冬屋顶覆雪）
  const body = m(U_BOX, clay(season.stationWall, { rough: 0.92 }), -0.4, 3.3, 0, 8, 5.6, 6.6);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);
  const roof = gableRoof(5.0, 3.5, 8.4, season.roof);
  roof.position.x = -0.4;
  roof.position.y = 6.05;
  g.add(roof);
  if (season.frozen) {
    const eave = m(U_BOX, clay(season.roofAlt, { rough: 0.9 }), -0.4, 6.2, 0, 10.6, 0.5, 8.9);
    eave.castShadow = true;
    g.add(eave);
  }
  // 烟囱
  g.add(m(U_BOX, clay(0x9a6a52, { rough: 1 }), 1.9, 9.0, -1.6, 1.3, 3.2, 1.3));
  g.add(m(U_BOX, clay(0x7d5340, { rough: 1 }), 1.9, 10.7, -1.6, 1.7, 0.32, 1.7));
  // 拱门 + 两扇暖窗（带奶油窗框）
  const doorMat = clay(0x8a5f43, { rough: 1 });
  g.add(m(U_BOX, doorMat, 1.2, 2.1, 3.33, 2.0, 3.0, 0.28));
  const arch = m(U_CYL, doorMat, 1.2, 3.6, 3.33, 1.0, 0.28, 1.0);
  arch.rotation.x = Math.PI / 2;
  g.add(arch);
  const glow = clay(0xffd97a, { rough: 0.4, emissive: 0xffb840, emissiveIntensity: season.frozen ? 1.3 : 0.5 });
  const frameMat = clay(0xfff8ea, { rough: 0.9 });
  for (const [wx, wy, wz, wdx, wdz] of [[-2.6, 3.6, 3.33, 0, 1], [4.0, 3.6, 0.0, 1, 0]]) {
    if (wdz) {
      g.add(m(U_BOX, frameMat, wx, wy, wz, 2.0, 2.0, 0.22));
      g.add(m(U_BOX, glow, wx, wy, wz + 0.06, 1.5, 1.5, 0.22));
    } else {
      g.add(m(U_BOX, frameMat, wx, wy, wz, 0.22, 2.0, 2.0));
      g.add(m(U_BOX, glow, wx + 0.06, wy, wz, 0.22, 1.5, 1.5));
    }
  }
  // 站号牌：木柱 + 状态色圆角牌（牌面印站号）
  const woodMat = clay(0x8a6242, { rough: 1 });
  const post = m(U_CYL, woodMat, 6.4, 4.2, 3.0, 0.24, 7.2, 0.24);
  post.castShadow = true;
  g.add(post);
  const board = m(U_BOX, clay(statusColor, { rough: 0.8 }), 6.4, 8.3, 3.0, 3.8, 2.7, 0.5);
  board.castShadow = true;
  g.add(board);
  const numMat = new THREE.MeshBasicMaterial({ map: signNumberTexture(no), transparent: true });
  for (const dz of [0.27, -0.27]) {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 2.0), numMat);
    face.position.set(6.4, 8.3, 3.0 + dz);
    if (dz < 0) face.rotation.y = Math.PI;
    g.add(face);
  }
  // 地面状态环
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(9.6, 0.36, 8, 48),
    new THREE.MeshBasicMaterial({ color: col(statusColor), transparent: true, opacity: 0.5 })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.62;
  g.add(ring);
  // 炊烟（动画时上升消散）
  for (let i = 0; i < 3; i += 1) {
    const puff = new THREE.Mesh(U_SPHERE, new THREE.MeshStandardMaterial({ color: col(0xffffff), roughness: 1, transparent: true, opacity: 0 }));
    puff.scale.setScalar(0.8);
    puff.visible = false;
    g.add(puff);
    smokeOut.push({ mesh: puff, base: new THREE.Vector3(1.9, 11.0, -1.6), phase: i / 3 + rand() * 0.1 });
  }
  g.position.set(p.x, y, p.z);
  g.rotation.y = (rand() - 0.5) * 0.5;
  g.scale.setScalar(1.5); // 微缩比例：站屋是沙盘上的主角之一，比轨道和火车大得多
  world.add(g);
}

// 紧凑站牌（奶油底 / 棕字）：「站号 · 地点」+ 状态圆点 / 阶段名小字，比原先的深色大卡片轻得多
function makeLabelSprite(no, place, stageName, status) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 124;
  const ctx = c.getContext('2d');
  const cssColor = '#' + status.color.toString(16).padStart(6, '0');
  const r = 30;
  ctx.fillStyle = 'rgba(255, 248, 235, 0.94)';
  ctx.shadowColor = 'rgba(90, 60, 30, 0.28)';
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.arcTo(c.width, 0, c.width, c.height, r);
  ctx.arcTo(c.width, c.height, 0, c.height, r);
  ctx.arcTo(0, c.height, 0, 0, r);
  ctx.arcTo(0, 0, c.width, 0, r);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  // 状态圆点
  ctx.fillStyle = cssColor;
  ctx.beginPath();
  ctx.arc(44, 62, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#5a3e2b';
  ctx.font = 'bold 42px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${no} · ${place}`, 72, 62);
  const titleW = 72 + ctx.measureText(`${no} · ${place}`).width;
  ctx.font = 'bold 26px "Microsoft YaHei", "PingFang SC", sans-serif';
  const badgeW = Math.ceil(ctx.measureText(status.label).width) + 30;
  ctx.fillStyle = cssColor;
  ctx.beginPath();
  ctx.arcTo(titleW + 18 + badgeW, 40, titleW + 18 + badgeW, 84, 20);
  ctx.arcTo(titleW + 18 + badgeW, 84, titleW + 18, 84, 20);
  ctx.arcTo(titleW + 18, 84, titleW + 18, 40, 20);
  ctx.arcTo(titleW + 18, 40, titleW + 18 + badgeW, 40, 20);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.fillText(status.label, titleW + 18 + badgeW / 2, 64);
  // 第二行：阶段名
  ctx.textAlign = 'left';
  ctx.fillStyle = '#8a6a52';
  ctx.font = '26px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(stageName.length > 14 ? `${stageName.slice(0, 13)}…` : stageName, 72, 100);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  tex.encoding = THREE.sRGBEncoding;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
}

/* ---- 季节小件装饰（小件一律走实例化批次） ---- */

// 南瓜：中球 + 八瓣放射状瓜瓣（交替深浅）+ 弯蒂（秋）
function addPumpkin(lobeBat, stemBat, x, z, y, s, rand) {
  const a = 0xe98a3b;
  const b = 0xdd7a2c;
  lobeBat.add(a, x, y + 0.9 * s, z, s, s * 0.78, s);
  for (let k = 0; k < 8; k += 1) {
    const th = (k / 8) * Math.PI * 2;
    lobeBat.add(k % 2 ? a : b, x + Math.cos(th) * 0.6 * s, y + 0.9 * s, z + Math.sin(th) * 0.6 * s, 0.52 * s, 0.76 * s, 0.36 * s, -th);
  }
  stemBat.add(0x6f8f4f, x + 0.08 * s, y + 1.85 * s, z, 0.13 * s, 0.7 * s, 0.13 * s, 0, 0, 0.28);
}

// 橡果：蛋身 + 深色帽（秋）
function addAcorn(lobeBat, x, z, y, s, rand) {
  const ry = rand() * Math.PI * 2;
  lobeBat.add(0xdcb586, x, y + 0.55 * s, z, 0.5 * s, 0.64 * s, 0.5 * s, ry);
  lobeBat.add(0x8a5e3c, x, y + 0.98 * s, z, 0.52 * s, 0.32 * s, 0.52 * s, ry);
  lobeBat.add(0x7a5638, x, y + 1.28 * s, z, 0.09 * s, 0.34 * s, 0.09 * s, ry, 0, (rand() - 0.5) * 0.6);
}

// 落叶地毯（秋）：枫叶薄片随机铺撒
function leafScatter(leafBat, rand, ok, colors, yOf, count = 70, scaleMul = 1) {
  for (let i = 0; i < count; i += 1) {
    const x = (rand() - 0.5) * (PLATE_W - 10);
    const z = (rand() - 0.5) * (PLATE_D - 10);
    if (!ok(x, z, 6)) continue;
    const s = (1.1 + rand() * 0.9) * scaleMul;
    leafBat.add(colors[Math.floor(rand() * colors.length)], x, yOf(x, z) + 0.12, z, s, s, s, rand() * Math.PI * 2);
  }
}

function addStone(lobeBat, x, z, y, s, rand, color) {
  lobeBat.add(color, x, y + 0.45 * s, z, s, s * 0.62, s * 0.84, rand() * Math.PI);
}

function addMushroom(world, x, z, y, s, rand) {
  const g = new THREE.Group();
  g.add(m(U_CYL, clay(0xf2e6cf, { rough: 1 }), 0, 0.5 * s, 0, 0.3 * s, 1.0 * s, 0.3 * s));
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.85 * s, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), clay(0xd95f4f, { rough: 0.9 }));
  cap.position.y = 0.95 * s;
  cap.castShadow = true;
  g.add(cap);
  g.position.set(x, y, z);
  g.rotation.y = rand() * Math.PI * 2;
  world.add(g);
  return g;
}

// 花丛：绿丘 + 彩色小花球（春 / 夏）
function addFlowerBush(lobeBat, x, z, y, s, rand, colors) {
  lobeBat.add(0x79b356, x, y + 0.45 * s, z, 2.6 * s, 1.0 * s, 2.2 * s, rand() * Math.PI);
  const n = 6 + Math.floor(rand() * 3);
  for (let i = 0; i < n; i += 1) {
    lobeBat.add(colors[Math.floor(rand() * colors.length)],
      x + (rand() - 0.5) * 3.8 * s, y + (0.95 + rand() * 0.5) * s, z + (rand() - 0.5) * 3.2 * s, 0.44 * s);
  }
}

// 郁金香：细茎 + 杯形花头（春）
function addTulips(lobeBat, stemBat, x, z, y, rand, colors) {
  const n = 3 + Math.floor(rand() * 4);
  for (let i = 0; i < n; i += 1) {
    const tx = x + (rand() - 0.5) * 6;
    const tz = z + (rand() - 0.5) * 5;
    const h = 1.5 + rand() * 0.8;
    stemBat.add(0x5f9f49, tx, y + h / 2, tz, 0.09, h, 0.09);
    lobeBat.add(colors[Math.floor(rand() * colors.length)], tx, y + h + 0.25, tz, 0.42, 0.5, 0.42, rand() * Math.PI);
  }
}

// 圆头木栅栏（春 / 冬），沿台面前缘
function addFenceRow(world, x0, x1, z, rand) {
  const g = new THREE.Group();
  const woodMat = clay(0xc9a06a, { rough: 1 });
  const n = Math.max(2, Math.round((x1 - x0) / 3.4));
  for (let i = 0; i <= n; i += 1) {
    const px = x0 + ((x1 - x0) * i) / n;
    const post = m(U_CYL, woodMat, px, 1.7, z, 0.3, 2.6, 0.3);
    post.castShadow = true;
    g.add(post, m(U_SPHERE, woodMat, px, 3.05, z, 0.38));
  }
  for (const yy of [1.5, 2.4]) g.add(m(U_BOX, woodMat, (x0 + x1) / 2, yy, z, x1 - x0 + 0.6, 0.28, 0.26));
  world.add(g);
}

// 小黄鸭（春）：浮在水面上随波漂
function makeDuck() {
  const g = new THREE.Group();
  const bodyMat = clay(0xf8d558, { rough: 0.9 });
  const body = m(U_SPHERE, bodyMat, 0, 0.4, 0, 1.05, 0.78, 1.35);
  body.castShadow = true;
  g.add(body);
  g.add(m(U_SPHERE, bodyMat, 0, 1.2, 0.75, 0.62));
  g.add(m(U_BOX, clay(0xef8f3f, { rough: 0.8 }), 0, 1.12, 1.38, 0.2, 0.14, 0.42));
  const dark = clay(0x3a3f46, { rough: 0.6 });
  g.add(m(U_SPHERE, dark, -0.22, 1.38, 1.12, 0.09), m(U_SPHERE, dark, 0.22, 1.38, 1.12, 0.09));
  return g;
}

// 荷叶与荷花（夏）
function addLilyPads(world, river, rand) {
  const padMat = clay(0x4c9a5f, { rough: 0.85 });
  const pads = [];
  for (let i = 0; i < 9; i += 1) {
    const t = 0.44 + (i / 9) * 0.2 + (rand() - 0.5) * 0.02;
    const p = river.curve.getPointAt(t);
    const pad = new THREE.Mesh(new THREE.CircleGeometry(2.2 + rand() * 1.4, 18, 0.35, Math.PI * 2 - 0.7), padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.rotation.z = rand() * Math.PI * 2;
    pad.position.set(p.x + (rand() - 0.5) * 3.6, 0.42, p.z + (rand() - 0.5) * 3.6);
    world.add(pad);
    pads.push(pad);
  }
  return pads;
}

function addLotus(lobeBat, x, z, s) {
  for (let k = 0; k < 6; k += 1) {
    const th = (k / 6) * Math.PI * 2;
    lobeBat.add(0xf7b8cc, x + Math.cos(th) * 0.5 * s, 0.42 + 0.55 * s, z + Math.sin(th) * 0.5 * s, 0.42 * s, 0.85 * s, 0.3 * s, -th, 0, 0);
  }
  lobeBat.add(0xfff3a0, x, 0.42 + 0.95 * s, z, 0.32 * s);
}

// 雪人（冬）
function addSnowman(world, x, z, y, rand) {
  const g = new THREE.Group();
  const white = clay(0xfdfdfa, { rough: 1 });
  const b1 = m(U_SPHERE, white, 0, 1.7, 0, 2.1, 2.0, 2.1);
  b1.castShadow = true;
  g.add(b1, m(U_SPHERE, white, 0, 4.0, 0, 1.5, 1.42, 1.5), m(U_SPHERE, white, 0, 5.75, 0, 1.05));
  const carrot = new THREE.Mesh(new THREE.ConeGeometry(0.3, 1.1, 10), clay(0xef8f3f, { rough: 0.85 }));
  carrot.rotation.x = Math.PI / 2;
  carrot.position.set(0, 5.85, 1.5);
  g.add(carrot);
  const dark = clay(0x3a3f46, { rough: 0.6 });
  g.add(m(U_SPHERE, dark, -0.34, 6.1, 0.92, 0.14), m(U_SPHERE, dark, 0.34, 6.1, 0.92, 0.14));
  g.add(m(U_SPHERE, dark, 0, 4.35, 1.42, 0.16), m(U_SPHERE, dark, 0, 3.7, 1.48, 0.16));
  const armMat = clay(0x7a5638, { rough: 1 });
  const armL = m(U_CYL, armMat, -1.7, 4.3, 0, 0.09, 2.6, 0.09);
  armL.rotation.z = 1.15;
  const armR = m(U_CYL, armMat, 1.7, 4.3, 0, 0.09, 2.6, 0.09);
  armR.rotation.z = -1.15;
  g.add(armL, armR);
  const scarf = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.3, 8, 20), clay(0xd95f4f, { rough: 0.95 }));
  scarf.rotation.x = Math.PI / 2;
  scarf.position.y = 5.0;
  g.add(scarf);
  g.position.set(x, y, z);
  g.rotation.y = rand() * Math.PI * 2;
  g.scale.setScalar(1.8);
  world.add(g);
  return g;
}

// 雪原小木屋（冬装饰，区别于站点小屋）：木墙 + 覆雪坡顶 + 暖窗
function addWinterCabin(world, x, z, y, rand) {
  const g = new THREE.Group();
  const body = m(U_BOX, clay(0x8a6648, { rough: 1 }), 0, 2.3, 0, 6, 4.6, 5);
  body.castShadow = true;
  g.add(body);
  const roof = gableRoof(3.9, 2.6, 6.4, 0xf6f9fc);
  roof.position.y = 4.6;
  g.add(roof);
  const glow = clay(0xffd97a, { rough: 0.4, emissive: 0xffb840, emissiveIntensity: 1.5 });
  g.add(m(U_BOX, glow, 0, 2.9, 2.62, 1.5, 1.4, 0.22));
  g.add(m(U_BOX, clay(0x5f4634, { rough: 1 }), 1.6, 1.5, 2.62, 1.4, 2.2, 0.24));
  g.add(m(U_BOX, clay(0x6e5040, { rough: 1 }), -1.4, 5.4, -1.0, 1.0, 2.4, 1.0));
  g.position.set(x, y - 0.1, z);
  g.rotation.y = (rand() - 0.5) * 1.2;
  g.scale.setScalar(1.6);
  world.add(g);
  return g;
}


function buildScene(canvas, route, plan, page, session, seasonOverride, terrainHint) {
  const stations = route.stations;
  if (!stations.length) return;
  const season = seasonOverride ? seasonInfo(seasonOverride) : seasonOf(new Date().getMonth());

  ensureThree()
    .then(() => {
      if (cleanup) cleanup();
      ensureUnitGeos();
      matCache = new Map();
      const W = clamp(canvas.clientWidth || 900, 320, 940);
      const H = Math.round(Math.max(W * 0.56, 320));

      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setSize(W, H);
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.outputEncoding = THREE.sRGBEncoding;
      // 不做色调映射：旧版 three.js 的背景图不参与色调映射，开了会和被雾化的桌面颜色对不上、露出接缝
      canvas.innerHTML = '';
      canvas.appendChild(renderer.domElement);
      renderer.domElement.style.cssText = 'width:100%;height:auto;display:block;border-radius:12px;cursor:grab;touch-action:none;';

      const scene = new THREE.Scene();
      const sky = skyTexture(season.skyTop, season.skyBottom);
      scene.background = sky;
      scene.fog = new THREE.Fog(col(season.fog), 520, 900);

      // 暖色主光（左后上方）+ 冷色补光 + 半球环境光：黏土哑光质感靠柔和的落地阴影
      scene.add(new THREE.HemisphereLight(col(0xfff6e8), col(season.hemiGround), 0.62));
      const sun = new THREE.DirectionalLight(col(season.frozen ? 0xfff4e6 : 0xfff1dc), 0.88);
      sun.position.set(-130, 200, 120);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.left = -150; sun.shadow.camera.right = 150;
      sun.shadow.camera.top = 150; sun.shadow.camera.bottom = -150;
      sun.shadow.camera.near = 60; sun.shadow.camera.far = 560;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.5;
      scene.add(sun);
      const fill = new THREE.DirectionalLight(col(0xdfeaff), 0.22);
      fill.position.set(150, 90, -130);
      scene.add(fill);

      const world = new THREE.Group();
      scene.add(world);

      /* ---- 路线：对齐真实地理方向并缩放适配台面 ---- */
      const g0 = stations[0];
      const g1 = stations[stations.length - 1];
      const geoVec = new THREE.Vector3(g1.lon - g0.lon, 0, -(g1.lat - g0.lat));
      if (geoVec.lengthSq() < 1e-6) geoVec.set(1, 0, -1);
      geoVec.normalize();

      const local = seasonShape(season.key);
      const localVec = local[local.length - 1].clone().sub(local[0]).normalize();
      const ang = Math.atan2(geoVec.z, geoVec.x) - Math.atan2(localVec.z, localVec.x);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      let aligned = local.map((p) => new THREE.Vector3(p.x * cos - p.z * sin, 1.6, p.x * sin + p.z * cos));
      const bb = new THREE.Box3().setFromPoints(aligned);
      const bw = Math.max(1, bb.max.x - bb.min.x);
      const bd = Math.max(1, bb.max.z - bb.min.z);
      const fit = Math.min(168 / bw, 116 / bd, 1.12);
      const bcx = (bb.max.x + bb.min.x) / 2;
      const bcz = (bb.max.z + bb.min.z) / 2;
      aligned = aligned.map((p) => new THREE.Vector3((p.x - bcx) * fit, 1.6, (p.z - bcz) * fit));
      const curve = new THREE.CatmullRomCurve3(aligned, false, 'catmullrom', 0.35);

      // 完成数按车站对应的阶段算（车站可能与阶段下标不一致）；生长与着色用 4 格/站口径
      const n = stations.length;
      const stationTs = stations.map((_, i) => Math.min(0.96, 0.05 + (0.9 * i) / Math.max(1, n - 1)));
      const stationPts = stationTs.map((t) => curve.getPointAt(t));
      const routePts = curve.getPoints(120);
      // 站房退到轨道一侧（像站台边的站房），小火车停靠时不被房子挡住；优先靠台面中心的那一侧
      const housePts = stationPts.map((p, i) => {
        const tan = curve.getTangentAt(stationTs[i]);
        const inside = (x, z) => Math.abs(x) < PLATE_W / 2 - 24 && Math.abs(z) < PLATE_D / 2 - 20;
        const cands = [[p.x + tan.z * 15, p.z - tan.x * 15], [p.x - tan.z * 15, p.z + tan.x * 15]].filter(([x, z]) => inside(x, z));
        if (!cands.length) return p.clone();
        cands.sort((a, b) => Math.abs(a[0]) + Math.abs(a[1]) - (Math.abs(b[0]) + Math.abs(b[1])));
        return new THREE.Vector3(cands[0][0], 1.6, cands[0][1]);
      });

      const rand = seededRand(route.province + plan.title + season.key);

      /* ---- 溪流：贯穿沙盘的 S 形曲线，优先与路线恰有一处交叉 ---- */
      const river = season.river ? chooseRiver(season, curve, housePts.concat(stationPts), rand) : null;
      // 海湾（夏）：溪流入海处摊开成小湾
      let bay = null;
      if (river && season.bay) {
        let tEnd = 0.08;
        let bestGap = -1;
        for (const t of [0.08, 0.92]) {
          const p = river.curve.getPointAt(t);
          const gap = Math.min(...stationPts.map((s) => (s.x - p.x) ** 2 + (s.z - p.z) ** 2));
          if (gap > bestGap) { bestGap = gap; tEnd = t; }
        }
        const p = river.curve.getPointAt(tEnd);
        const q = river.curve.getPointAt(tEnd < 0.5 ? tEnd + 0.06 : tEnd - 0.06);
        const dir = p.clone().sub(q).setY(0).normalize();
        bay = { x: p.x + dir.x * 11, z: p.z + dir.z * 11, rx: 29, rz: 21, dir };
      }

      const flatZones = stationPts.concat(housePts).map((p) => ({ x: p.x, z: p.z, r0: 12, r1: 22 }));
      if (bay) flatZones.push({ x: bay.x, z: bay.z, r0: 26, r1: 40 });
      const riverZone = river ? { pts: river.pts, r0: river.halfBank + 3, r1: river.halfBank + 15 } : null;

      /* ---- 沙盘生长：每个物件按「离路线最近点的里程 t + 到路线的距离 d」记录生长时刻。
         小火车里程走到 t 才开始长，之后再按距离像涟漪一样向外扩散；火车没到过的地方保持荒漠 ---- */
      const routeSamples = [];
      for (let i = 0; i <= 160; i += 1) routeSamples.push(curve.getPointAt(i / 160));
      const nearRoute = (x, z) => {
        let best = Infinity;
        let bi = 0;
        for (let i = 0; i < routeSamples.length; i += 1) {
          const dx = routeSamples[i].x - x;
          const dz = routeSamples[i].z - z;
          const v = dx * dx + dz * dz;
          if (v < best) { best = v; bi = i; }
        }
        return { t: bi / (routeSamples.length - 1), d: Math.sqrt(best) };
      };
      const gOf = (x, z) => {
        const nr = nearRoute(x, z);
        const j = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
        return { t: nr.t + (j - Math.floor(j)) * 0.02, d: nr.d };
      };

      /* ---- 指纹地貌（P1-3）：关注多+掌握深 → 已开垦农田；关注多+掌握浅 → 雾区。
         无指纹（terrainHint 为空）时 zones 为空数组，完全回退到 4 格/站进度着色，不白屏不全荒 ---- */
      const zones = { grown: [], fog: [] };
      const zoneLabels = [];
      if (terrainHint && (terrainHint.farmland?.length || terrainHint.fog?.length)) {
        // 落点避让：台面内 + 避开路线走廊 / 站屋 / 溪流 / 海湾（与物件放置同一套规则）
        const zoneOk = (x, z) =>
          Math.abs(x) < PLATE_W / 2 - 14 &&
          Math.abs(z) < PLATE_D / 2 - 12 &&
          !routePts.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 11 * 11) &&
          housePts.every((p) => (p.x - x) ** 2 + (p.z - z) ** 2 > 20 * 20) &&
          (!river || distToPolyline(x, z, river.pts) > river.halfBank + 8) &&
          (!bay || Math.hypot(x - bay.x, z - bay.z) > bay.rx + 6);
        const placeZone = () => {
          for (let i = 0; i < 40; i += 1) {
            const x = (rand() - 0.5) * (PLATE_W - 34);
            const z = (rand() - 0.5) * (PLATE_D - 26);
            if (!zoneOk(x, z)) continue;
            if (zones.grown.concat(zones.fog).some((zz) => Math.hypot(x - zz.x, z - zz.z) < 44)) continue;
            return { x, z, r: 19 + rand() * 8 };
          }
          return null;
        };
        for (const name of (terrainHint.farmland || []).slice(0, 1)) {
          const spot = placeZone();
          if (spot) {
            zones.grown.push(spot);
            zoneLabels.push({ ...spot, text: `🌾 已开垦 · ${name}` });
          }
        }
        for (const name of (terrainHint.fog || []).slice(0, 2)) {
          const spot = placeZone();
          if (spot) {
            zones.fog.push(spot);
            zoneLabels.push({ ...spot, text: `🌫 雾区 · ${name}` });
          }
        }
      }

      const terrain = makeTerrain(season, rand, riverZone, flatZones, gOf, zones);
      const groundY = terrain.height;
      // 指纹地貌挂牌：农田「想去能去」、雾区「想去还没去过」（叙事：你的收藏夹，就是学习版图的草稿）
      for (const zl of zoneLabels) {
        const sprite = makeZoneSprite(zl.text);
        sprite.position.set(zl.x, groundY(zl.x, zl.z) + 13, zl.z);
        sprite.scale.set(34, 6.4, 1);
        world.add(sprite);
      }

      /* ---- 托盘 + 地形 + 承影桌面 ---- */
      buildTray(world, season);
      world.add(terrain.mesh);
      const table = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1100), clay(season.fog, { rough: 1 }));
      table.rotation.x = -Math.PI / 2;
      table.position.y = -11.7;
      table.receiveShadow = true;
      world.add(table);

      /* ---- 交叉 → 拱桥；轨道与火车在桥跨内按拱形抬升 ---- */
      const crossings = river ? findCrossings(curve, river) : [];
      const trackY = (x, z) => groundY(x, z) + 0.12 + liftAt(crossings, x, z);
      buildTrack(world, curve, season, trackY);
      if (river) buildRiver(world, river, season, groundY, rand);
      crossings.forEach((c) => addBridge(world, c, groundY(c.p.x, c.p.z)));

      // 海湾（夏）：沙滩 + 海水面 + 浪纹
      if (bay) {
        const sand = m(U_SPHERE, clay(season.bank, { rough: 1 }), bay.x, 0.06, bay.z, bay.rx, 0.16, bay.rz, Math.atan2(bay.dir.x, bay.dir.z));
        sand.receiveShadow = true;
        world.add(sand);
        const sea = m(U_SPHERE, clay(season.water, { rough: 0.3 }), bay.x + bay.dir.x * 3, 0.2, bay.z + bay.dir.z * 3, bay.rx - 6, 0.16, bay.rz - 6, Math.atan2(bay.dir.x, bay.dir.z));
        world.add(sea);
        for (const k of [-1, 1]) {
          const foam = m(U_SPHERE, clay(season.waterHi, { rough: 0.4 }), bay.x + bay.dir.x * 3 + bay.dir.z * k * 5, 0.36, bay.z + bay.dir.z * 3 - bay.dir.x * k * 5, bay.rx - 13, 0.08, 2.2, Math.atan2(bay.dir.x, bay.dir.z));
          world.add(foam);
        }
      }

      /* ---- 站点：黏土小站屋 + 紧凑站牌（始终可见：它们是目标） ---- */
      const smokeOut = [];
      const trunks = new THREE.Group();
      stations.forEach((st, i) => {
        const stageOfStation = plan.stages.find((s) => s.id === st.stageId);
        const prog = stationProgress(plan, session, st.stageId);
        const meta = stationGrowthMeta(stageOfStation, prog);
        // 半熟站（25%~75%）在站牌徽章上亮出百分比，一眼看出这一站长到哪一格
        const label = prog > 0 && prog < 100 ? `${meta.label} ${prog}%` : meta.label;
        const p = housePts[i];
        const y = groundY(p.x, p.z);
        addStationHouse(world, p, y, meta.color, season, seededRand(route.province + i), smokeOut, i + 1);
        const sprite = makeLabelSprite(String(i + 1), st.place, st.stageName, { ...meta, label });
        sprite.position.set(p.x, y + 29, p.z);
        sprite.scale.set(36, 8.7, 1);
        world.add(sprite);
      });

      /* ---- 小火车：机车 + 季节货运敞车 + 客车厢（模型见 train.js） ---- */
      const trainBuild = buildClayTrain(season, { clay, m, col, U_BOX, U_CYL, U_SPHERE });
      const train = trainBuild.group;
      world.add(train);

      // 刘看山 GIF 叠层：站在驾驶室顶的「列车长」（HTML img 原生播动图，每帧投影跟随火车）
      const mascotImg = document.createElement('img');
      mascotImg.className = 'train-mascot';
      mascotImg.src = '/img/kanshan/idle.gif';
      mascotImg.alt = '列车长刘看山';
      mascotImg.style.cssText =
        'position:absolute;left:-999px;top:-999px;width:60px;pointer-events:none;z-index:5;' +
        'filter:drop-shadow(0 3px 5px rgba(0,0,0,0.35));transform:translate(-50%,-100%);';
      canvas.style.position = 'relative';
      canvas.appendChild(mascotImg);

      // 蒸汽团（从烟囱口升起）
      const puffs = [];
      const _mascotV = new THREE.Vector3();
      const _smokeV = new THREE.Vector3();
      for (let i = 0; i < 5; i += 1) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.9 + i * 0.22, 8, 8), new THREE.MeshStandardMaterial({ color: col(0xffffff), transparent: true, opacity: 0.7, roughness: 1 }));
        puff.visible = false;
        world.add(puff);
        puffs.push(puff);
      }

      /* ---- 布置辅助 ---- */
      const corridorClear = (x, z, d = 10) => !routePts.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < d * d);
      const stationClear = (x, z, d = 21) => housePts.every((p) => (p.x - x) ** 2 + (p.z - z) ** 2 > d * d);
      const riverClear = (x, z, d = 0) => !river || distToPolyline(x, z, river.pts) > river.halfBank + 6 + d;
      const bayClear = (x, z) => !bay || Math.hypot(x - bay.x, z - bay.z) > bay.rx + 5;
      const insidePlate = (x, z, margin = 8) => Math.abs(x) < PLATE_W / 2 - margin && Math.abs(z) < PLATE_D / 2 - margin;
      const okSpot = (x, z, d = 10) => insidePlate(x, z) && corridorClear(x, z, d) && stationClear(x, z, 21) && riverClear(x, z) && bayClear(x, z);

      // 网格抖动撒点：台面划成网格、种子乱序后逐格尝试放置——比纯随机更均匀
      function scatterGrid(cols, rows, maxCount, tryPlace) {
        const cells = [];
        for (let i = 0; i < cols; i += 1) {
          for (let j = 0; j < rows; j += 1) {
            cells.push([
              -PLATE_W / 2 + (PLATE_W * (i + 0.5)) / cols + (rand() - 0.5) * (PLATE_W / cols) * 0.9,
              -PLATE_D / 2 + (PLATE_D * (j + 0.5)) / rows + (rand() - 0.5) * (PLATE_D / rows) * 0.9
            ]);
          }
        }
        for (let k = cells.length - 1; k > 0; k -= 1) {
          const r = Math.floor(rand() * (k + 1));
          const tmp = cells[k];
          cells[k] = cells[r];
          cells[r] = tmp;
        }
        let placed = 0;
        for (const [x, z] of cells) {
          if (placed >= maxCount) break;
          if (!tryPlace(x, z)) continue;
          placed += 1;
        }
        return placed;
      }
      const pick = (arr) => arr[Math.floor(rand() * arr.length)];
      // 在台面内反复随机取点，直到通过避让检查（雪人 / 木屋这类单件装饰用）
      const findSpot = (tries, ok) => {
        for (let i = 0; i < tries; i += 1) {
          const x = (rand() - 0.5) * (PLATE_W - 30);
          const z = (rand() - 0.5) * (PLATE_D - 24);
          if (ok(x, z)) return { x, z };
        }
        return null;
      };

      /* ---- 生长登记：实例化批次设 gOf 即参与生长；独立物件（树干、椰树、雪人……）逐个登记 ---- */
      const lobeBat = new Inst(LOBE_GEO);
      const stemBat = new Inst(U_CYL, false);
      const leafBat = new Inst(LEAF_GEO, false);
      const barrenBat = new Inst(LOBE_GEO, false, { reverse: true }); // 荒漠灌木 / 碎石，长草时消失
      lobeBat.gOf = gOf;
      stemBat.gOf = gOf;
      leafBat.gOf = gOf;
      barrenBat.gOf = gOf;
      const growObjs = [];
      const regGrow = (obj, x, z, reverse = false) => {
        const spot = gOf(x, z);
        growObjs.push({ obj, t: spot.t, d: spot.d, base: obj.scale.x, s: reverse ? 1 : 0, reverse });
        obj.visible = reverse;
        return obj;
      };
      const plantTree = (x, z, s, ramp, opt) => {
        addLeafTree(lobeBat, x, z, groundY(x, z), s, ramp, season.trunk, rand, { trunks, ...opt });
        regGrow(trunks.children[trunks.children.length - 1], x, z);
      };

      /* ---- 季节专属环境装饰 ---- */
      if (season.key === '春') {
        scatterGrid(14, 10, 26, (x, z) => {
          if (!okSpot(x, z, 13)) return false;
          const blossom = rand() < season.blossomChance;
          plantTree(x, z, 1.35 + rand() * 0.6, blossom ? pick(season.ramps.slice(0, 2)) : pick(season.ramps.slice(2)));
          return true;
        });
        scatterGrid(13, 9, 34, (x, z) => {
          if (!okSpot(x, z, 7)) return false;
          addFlowerBush(lobeBat, x, z, groundY(x, z), 1.3 + rand() * 0.7, rand, season.flowers);
          return true;
        });
        scatterGrid(11, 8, 24, (x, z) => {
          if (!okSpot(x, z, 6)) return false;
          addTulips(lobeBat, stemBat, x, z, groundY(x, z), rand, season.flowers);
          return true;
        });
        // 落樱：地面铺一层粉白花瓣
        leafScatter(leafBat, rand, (x, z, d) => okSpot(x, z, d), [0xf7b8cc, 0xfbd3e0, 0xffffff], groundY, 110, 0.55);
        for (let i = 0; i < 12; i += 1) {
          const x = (rand() - 0.5) * (PLATE_W - 20);
          const z = (rand() - 0.5) * (PLATE_D - 16);
          if (!okSpot(x, z, 7)) continue;
          addStone(lobeBat, x, z, groundY(x, z), 1.2 + rand() * 1.0, rand, season.stone);
        }
      }

      if (season.key === '夏') {
        if (bay) {
          // 椰树立在海湾靠陆地一侧
          const base = Math.atan2(bay.dir.z, bay.dir.x) + Math.PI;
          for (let i = 0; i < 3; i += 1) {
            const a = base + (i - 1) * 0.9;
            const px = bay.x + Math.cos(a) * (bay.rx + 3);
            const pz = bay.z + Math.sin(a) * (bay.rz + 3);
            if (insidePlate(px, pz, 10) && stationClear(px, pz) && corridorClear(px, pz, 8)) regGrow(addPalmTree(world, px, pz, groundY(px, pz), 1.1 + rand() * 0.3, rand), px, pz);
          }
        }
        scatterGrid(14, 10, 26, (x, z) => {
          if (!okSpot(x, z, 13)) return false;
          plantTree(x, z, 1.4 + rand() * 0.65, pick(season.ramps));
          return true;
        });
        scatterGrid(11, 8, 16, (x, z) => {
          if (!okSpot(x, z, 7)) return false;
          addFlowerBush(lobeBat, x, z, groundY(x, z), 1.2 + rand() * 0.6, rand, season.flowers);
          return true;
        });
        if (river && season.lily) {
          addLilyPads(world, river, rand).forEach((pad) => regGrow(pad, pad.position.x, pad.position.z));
          for (let i = 0; i < 3; i += 1) {
            const p = river.curve.getPointAt(0.47 + i * 0.06);
            addLotus(lobeBat, p.x + (rand() - 0.5) * 2.5, p.z + (rand() - 0.5) * 2.5, 1.8 + rand() * 0.5);
          }
        }
        // 海鸥剪影
        for (let i = 0; i < 3; i += 1) {
          const c = document.createElement('canvas');
          c.width = 64; c.height = 40;
          const ctx = c.getContext('2d');
          ctx.strokeStyle = 'rgba(60,70,90,.8)';
          ctx.lineWidth = 5;
          ctx.beginPath();
          ctx.moveTo(4, 26); ctx.quadraticCurveTo(20, 6, 32, 22);
          ctx.quadraticCurveTo(44, 6, 60, 26);
          ctx.stroke();
          const gull = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true }));
          gull.position.set((rand() - 0.5) * 200, 52 + rand() * 20, (rand() - 0.5) * 120);
          gull.scale.set(8, 5, 1);
          world.add(gull);
        }
      }

      if (season.key === '秋') {
        scatterGrid(14, 10, 26, (x, z) => {
          if (!okSpot(x, z, 13)) return false;
          plantTree(x, z, 1.4 + rand() * 0.65, pick(season.ramps));
          return true;
        });
        // 果园（挂果的果树）
        scatterGrid(8, 6, 5, (x, z) => {
          if (!okSpot(x, z, 13)) return false;
          plantTree(x, z, 1.1 + rand() * 0.35, [0xdf8f3f, 0xe9a24f, 0xf2bd6a], { fruits: true });
          return true;
        });
        // 南瓜地
        scatterGrid(10, 8, 18, (x, z) => {
          if (!okSpot(x, z, 7)) return false;
          addPumpkin(lobeBat, stemBat, x, z, groundY(x, z), 2.4 + rand() * 1.4, rand);
          return true;
        });
        for (let i = 0; i < 14; i += 1) {
          const x = (rand() - 0.5) * (PLATE_W - 20);
          const z = (rand() - 0.5) * (PLATE_D - 16);
          if (!okSpot(x, z, 6)) continue;
          addAcorn(lobeBat, x, z, groundY(x, z), 2.0 + rand() * 1.1, rand);
        }
        for (let i = 0; i < 9; i += 1) {
          const x = (rand() - 0.5) * (PLATE_W - 20);
          const z = (rand() - 0.5) * (PLATE_D - 16);
          if (!okSpot(x, z, 6)) continue;
          regGrow(addMushroom(world, x, z, groundY(x, z), 1.3 + rand() * 0.8, rand), x, z);
        }
        leafScatter(leafBat, rand, (x, z, d) => okSpot(x, z, d), season.leafColors, groundY, 110);
        for (let i = 0; i < 10; i += 1) {
          const x = (rand() - 0.5) * (PLATE_W - 20);
          const z = (rand() - 0.5) * (PLATE_D - 16);
          if (!okSpot(x, z, 7)) continue;
          addStone(lobeBat, x, z, groundY(x, z), 1.3 + rand() * 1.0, rand, season.stone);
        }
      }

      if (season.key === '冬') {
        scatterGrid(14, 10, 22, (x, z) => {
          if (!okSpot(x, z, 13)) return false;
          addPineTree(lobeBat, trunks, x, z, groundY(x, z), 1.3 + rand() * 0.8, rand, season.pine);
          regGrow(trunks.children[trunks.children.length - 1], x, z);
          return true;
        });
        scatterGrid(12, 9, 12, (x, z) => {
          if (!okSpot(x, z, 13)) return false;
          plantTree(x, z, 1.2 + rand() * 0.5, pick(season.ramps), { snowCaps: true, sparse: true });
          return true;
        });
        for (let i = 0; i < 2; i += 1) {
          const s = findSpot(60, (x, z) => okSpot(x, z, 13));
          if (s) regGrow(addSnowman(world, s.x, s.z, groundY(s.x, s.z), rand), s.x, s.z);
        }
        for (let i = 0; i < 2; i += 1) {
          const s = findSpot(60, (x, z) => okSpot(x, z, 22));
          if (s) regGrow(addWinterCabin(world, s.x, s.z, groundY(s.x, s.z), rand), s.x, s.z);
        }
        // 雪堆
        for (let i = 0; i < 18; i += 1) {
          const x = (rand() - 0.5) * (PLATE_W - 20);
          const z = (rand() - 0.5) * (PLATE_D - 16);
          if (!okSpot(x, z, 8)) continue;
          lobeBat.add(0xffffff, x, groundY(x, z) + 0.3, z, 4 + rand() * 3, 1.3 + rand() * 0.8, 3 + rand() * 2, rand() * Math.PI);
        }
      }

      // 栅栏（春 / 冬）沿前缘，避开溪流出口
      if (season.fences && river?.axis === 'z') {
        const exitX = river.curve.getPointAt(river.curve.getPointAt(0).z > river.curve.getPointAt(1).z ? 1 : 0).x;
        const z = PLATE_D / 2 - 8;
        for (const [x0, x1] of [[-PLATE_W / 2 + 12, exitX - 16], [exitX + 16, PLATE_W / 2 - 12]]) {
          if (x1 - x0 > 14) addFenceRow(world, x0, x1, z, rand);
        }
      }

      /* ---- 荒漠装饰（火车到过之前的样子）：枯灌木 / 碎石 / 枯树，长草时消失 ---- */
      scatterGrid(13, 9, 46, (x, z) => {
        if (!insidePlate(x, z, 6) || !corridorClear(x, z, 4) || !stationClear(x, z, 15) || !riverClear(x, z, 2) || !bayClear(x, z)) return false;
        if (rand() < 0.55) barrenBat.add(season.dryShrub, x, groundY(x, z) + 0.5, z, 1.3 + rand() * 0.9, 0.8 + rand() * 0.6, 1.3 + rand() * 0.9, rand() * Math.PI);
        else barrenBat.add(season.dryRock, x, groundY(x, z) + 0.3, z, 0.9 + rand() * 0.8, 0.55 + rand() * 0.35, 0.8 + rand() * 0.6, rand() * Math.PI);
        return true;
      });
      if (!season.frozen) {
        for (let i = 0; i < 12; i += 1) {
          const s = findSpot(30, (x, z) => insidePlate(x, z, 10) && corridorClear(x, z, 7) && stationClear(x, z, 18) && riverClear(x, z, 3) && bayClear(x, z));
          if (s) regGrow(addDeadTree(world, s.x, s.z, groundY(s.x, s.z), 1.1 + rand() * 0.5, rand, 0x8b7660), s.x, s.z, true);
        }
      }

      // 小件批次落盘（树冠团簇、南瓜、卵石、落叶……）
      lobeBat.build(world);
      stemBat.build(world);
      leafBat.build(world);
      barrenBat.build(world);
      world.add(trunks);

      // 季节粒子（花瓣 / 萤光 / 落叶 / 雪）
      const pGeo = new THREE.BufferGeometry();
      const pCount = 380;
      const pArr = new Float32Array(pCount * 3);
      for (let i = 0; i < pCount; i += 1) {
        pArr[i * 3] = (Math.random() - 0.5) * 220;
        pArr[i * 3 + 1] = 6 + Math.random() * 70;
        pArr[i * 3 + 2] = (Math.random() - 0.5) * 150;
      }
      pGeo.setAttribute('position', new THREE.BufferAttribute(pArr, 3));
      const particles = new THREE.Points(
        pGeo,
        new THREE.PointsMaterial({ color: col(season.particle), size: season.particleSize, transparent: true, opacity: 0.85 })
      );
      particles.frustumCulled = false;
      world.add(particles);

      /* ---- 相机：俯角约 38° 的 3/4 视角，按画布宽高比自动取距离让托盘撑满画面 ---- */
      const ELEV = (38 * Math.PI) / 180;
      const VFOV = (32 * Math.PI) / 180;
      const aspect = W / H;
      const fitDistance = (rot) => {
        const aw = TRAY_W * Math.cos(rot) + TRAY_D * Math.sin(rot);
        const ad = TRAY_W * Math.sin(rot) + TRAY_D * Math.cos(rot);
        const needW = aw / 0.95 + 10;
        const needH = ad * Math.sin(ELEV) + 46;
        const tanHalf = Math.tan(VFOV / 2);
        return Math.max(needW / (2 * tanHalf * aspect), needH / (2 * tanHalf));
      };
      let rotY = -0.5;
      const D0 = fitDistance(Math.abs(rotY));
      let zoom = D0;
      const camera = new THREE.PerspectiveCamera((VFOV * 180) / Math.PI, aspect, 1, 2000);
      const placeCamera = () => {
        camera.position.set(0, zoom * Math.sin(ELEV) + 3, zoom * Math.cos(ELEV));
        camera.lookAt(0, 3, 0);
      };

      /* ---- 沙盘生长：进度 + 开场动画 ---- */
      const total = stations.length;
      // 生长百分比按 4 格/站均值；小火车停靠里程与它同刻度（0~1），生长到哪开到哪
      const pctTarget = growthPct(plan, session, route);
      const trainT = Math.min(1, pctTarget / 100);
      const nextStage = plan.stages.find((st) => st.status !== 'reviewed');
      // 进度卡（沙盘左上角）
      const growthUI = el(`
        <div class="map-growth mg-intro${pctTarget >= 100 ? ' mg-done' : ''}">
          <div class="mg-head"><span>🌱 沙盘生长</span><b class="mg-pct">0%</b></div>
          <div class="mg-bar"><i class="mg-fill"></i></div>
          <div class="mg-tip">${route.needsRefresh
            ? '请重新生成路线，让沙盘与当前学习阶段同步。'
            : pctTarget >= 100
              ? `🎉 全部 ${total} 站都已达成，整片沙盘长满了！`
              : `完成「${esc(nextStage ? nextStage.name : '下一阶段')}」阶段的复盘，小火车就开往下一站，沿途长出新的风景`}</div>
        </div>`);
      canvas.appendChild(growthUI);
      const mgFill = growthUI.querySelector('.mg-fill');
      const mgPct = growthUI.querySelector('.mg-pct');
      const setGrowthUI = (frac) => {
        const pct = Math.round(pctTarget * clamp(frac, 0, 1));
        mgFill.style.width = `${pct}%`;
        mgPct.textContent = `${pct}%`;
      };
      // 开场：小火车从第 1 站开到停靠站（紧贴轨道先长出一圈），停站后涟漪继续向两侧扩散
      const rideDur = 0.8 + 3.6 * trainT;
      const rippleDur = 2.6;
      const RADIUS0 = 9;
      const RADIUS1 = 100;
      const easeInOut = (u) => u * u * (3 - 2 * u);
      let introDone = false;
      // 火车抵达终点后里程再往前多走一小段：终点站附近物件的里程可达 1.0，否则 100% 时它们永远长不满
      const posEnd = trainT >= 1 ? 1.12 : trainT;
      const growthAt = (tt) => {
        const u = clamp(tt / rideDur, 0, 1);
        const r = clamp(tt / (rideDur + rippleDur), 0, 1);
        return {
          pos: trainT * easeInOut(u) + (posEnd - trainT) * (1 - (1 - r) * (1 - r)),
          ripple: SPREAD * (RADIUS0 + (RADIUS1 - RADIUS0) * (1 - (1 - r) * (1 - r))),
          frac: u
        };
      };
      const setGrowth = (pos, ripple) => {
        lobeBat.setProgress(pos, ripple);
        stemBat.setProgress(pos, ripple);
        leafBat.setProgress(pos, ripple);
        barrenBat.setProgress(pos, ripple);
        for (let i = 0; i < growObjs.length; i += 1) {
          const o = growObjs[i];
          const k = clamp(Math.min(pos - o.t, ripple - SPREAD * o.d) / 0.05, 0, 1);
          const s = o.reverse ? 1 - k : popOut(k);
          if (s === o.s) continue;
          o.s = s;
          o.obj.visible = s > 0.001;
          o.obj.scale.setScalar(o.base * s);
        }
        paintTerrain(terrain, pos, ripple);
      };
      canvas.__mapKitGrowth = { setGrowth, trainT, pctTarget }; // 调试句柄：控制台可手动拨动生长进度

      placeCamera();
      renderer.render(scene, camera);
      canvas.__mapKit = { world, camera, renderer, train: trainBuild }; // 调试句柄：控制台可直接检查场景与列车

      let dragging = false;
      let lastX = 0;
      let downX = 0;
      let downY = 0;
      // 触屏双指捏合缩放：跟踪活动指针，两指间距比例换算相机距离（与滚轮缩放共用 zoom 通道）
      const pointers = new Map();
      let pinchStartDist = 0;
      let pinchStartZoom = 0;
      let pinched = false;
      const dom = renderer.domElement;
      const pinchDist = () => {
        const [a, b] = [...pointers.values()];
        return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      };
      const onUp = (e) => {
        pointers.delete(e.pointerId);
        if (pointers.size < 2) pinchStartDist = 0;
        if (!pointers.size) pinched = false;
        dragging = false;
        dom.style.cursor = 'grab';
        // 点一下（位移 < 6px、非拖拽/捏合手势）算站台点击：拖拽旋转不触发（P1-5）
        if (e && e.type !== 'pointercancel' && !pinched && Math.hypot(e.clientX - downX, e.clientY - downY) < 6) pickStation(e);
      };
      dom.addEventListener('pointerdown', (e) => {
        pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
        if (pointers.size === 2) {
          // 第二根手指落下 → 切入捏合缩放，终止单指旋转与点击判定
          dragging = false;
          pinched = true;
          pinchStartDist = pinchDist();
          pinchStartZoom = zoom;
        } else {
          dragging = true;
          lastX = e.clientX;
          downX = e.clientX;
          downY = e.clientY;
        }
        dom.style.cursor = 'grabbing';
      });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);

      // 站台点击 → 找最近的站（站屋顶点投影到屏幕，阈值内即命中）
      const pickStation = (e) => {
        const rect = renderer.domElement.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        let best = -1;
        let bestDist = 54;
        const v = new THREE.Vector3();
        for (let i = 0; i < housePts.length; i += 1) {
          const p = housePts[i];
          v.set(p.x, groundY(p.x, p.z) + 12, p.z).project(camera);
          const sx = (v.x * 0.5 + 0.5) * rect.width;
          const sy = (-v.y * 0.5 + 0.5) * rect.height;
          const d = Math.hypot(sx - cx, sy - cy);
          if (d < bestDist) {
            bestDist = d;
            best = i;
          }
        }
        if (best >= 0) openStationCard(best);
      };

      // 站台卡：站名 + 掌握度环 + 该站知乎内容 + 直达学习/测验（地图从彩蛋变成社区内容的空间化入口）
      const openStationCard = (i) => {
        canvas.querySelectorAll('.map-station-card').forEach((c) => c.remove());
        const st = stations[i];
        const stage = plan.stages.find((s) => s.id === st.stageId);
        if (!stage) return;
        const mastery = Math.round(stage.topics.reduce((a, t) => a + (Number(t.mastery) || 0), 0) / Math.max(1, stage.topics.length));
        const prog = stationProgress(plan, session, stage.id);
        const meta = stationGrowthMeta(stage, prog);
        const statusColor = '#' + meta.color.toString(16).padStart(6, '0');
        const label = prog > 0 && prog < 100 ? `${meta.label} ${prog}%` : meta.label;
        const card = el(`
          <div class="map-station-card">
            <div class="row-between">
              <b>🚉 第${i + 1}站 · ${esc(st.place)}</b>
              <button class="btn btn-outline btn-sm ms-close" title="关闭">✕</button>
            </div>
            <div style="color:var(--ink-2);font-size:12.5px;margin-top:2px;">${esc(stage.name)} · <span style="color:${statusColor};font-weight:600;">${esc(label)}</span></div>
            <div style="display:flex;align-items:center;gap:10px;margin-top:8px;">
              ${masteryRing(mastery)}
              <div style="font-size:12.5px;color:var(--ink-2);">阶段掌握度 <b>${mastery}%</b><br/>${esc(st.blurb || stage.goal || '完成本阶段四格，沙盘就长满这一站')}</div>
            </div>
            <div class="ms-zhihu" style="margin-top:10px;color:var(--ink-3);font-size:12.5px;">🔍 正在从知乎取这一站的内容…</div>
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button class="btn btn-primary btn-sm ms-learn">📖 去学习</button>
              <button class="btn btn-outline btn-sm ms-quiz">✍️ 去测验</button>
            </div>
          </div>`);
        card.style.cssText = 'position:absolute;left:12px;bottom:12px;width:min(330px,calc(100% - 24px));z-index:6;';
        canvas.appendChild(card);
        card.querySelector('.ms-close').addEventListener('click', () => card.remove());
        card.querySelector('.ms-learn').addEventListener('click', () => { location.hash = `#/learn/${stage.id}`; });
        card.querySelector('.ms-quiz').addEventListener('click', () => { location.hash = `#/quiz/${stage.id}`; });
        // 知乎内容：优先复用规划时已检索好的 stage.zhihu（省额度），没有再按「地名+知识点」现场检索（走 24h 缓存）
        const slot = card.querySelector('.ms-zhihu');
        const renderItems = (items) => {
          slot.innerHTML = items.length
            ? items
                .slice(0, 3)
                .map(
                  (it) =>
                    `<a class="zhihu-res-chip" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" title="${esc(it.title)}">🔍 ${esc(String(it.title).slice(0, 20))}${it.votes ? ` · 👍${it.votes}` : ''}</a>`
                )
                .join(' ')
            : '这一站暂时没检到知乎内容（不影响学习，稍后再来看看）';
        };
        const cached = Array.isArray(stage.zhihu?.items) ? stage.zhihu.items : [];
        if (cached.length) {
          renderItems(cached);
          return;
        }
        api
          .mapStation(stage.id)
          .then((out) => renderItems(out.items || []))
          .catch(() => renderItems([]));
      };
      dom.addEventListener('pointermove', (e) => {
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
        if (pointers.size === 2 && pinchStartDist > 0) {
          // 手指张开（间距变大）→ 相机拉近（zoom 变小）；捏合则拉远
          zoom = clamp(pinchStartZoom * (pinchStartDist / pinchDist()), D0 * 0.45, D0 * 1.5);
          return;
        }
        if (!dragging) return;
        rotY += (e.clientX - lastX) * 0.005;
        lastX = e.clientX;
      });
      dom.addEventListener('wheel', (e) => {
        e.preventDefault();
        zoom = clamp(zoom + e.deltaY * 0.22, D0 * 0.45, D0 * 1.5);
      }, { passive: false });

      // 小黄鸭（春）：沿溪流缓漂
      const ducks = [];
      if (season.ducks && river) {
        [0.3, 0.5, 0.72].forEach((base, i) => {
          const d = makeDuck();
          d.scale.setScalar(1.4);
          world.add(d);
          const dp0 = river.curve.getPointAt(base);
          regGrow(d, dp0.x, dp0.z);
          ducks.push({ grp: d, base, speed: 0.006 + rand() * 0.004, off: (rand() - 0.5) * 2.4 });
        });
      }

      let raf;
      const clock = new THREE.Clock();
      // 车轮转角按实际走过的弧长累计：火车停站时静止，行驶时才转（弧长 ÷ 轮半径）
      const curveLen = curve.getLength();
      let lastPos = 0;
      let driverAngle = 0;
      let coasterAngle = 0;

      function animate() {
        raf = requestAnimationFrame(animate);
        const t = clock.getElapsedTime();

        let pos;
        if (!introDone) {
          const gr = growthAt(t);
          pos = gr.pos;
          setGrowth(gr.pos, gr.ripple);
          setGrowthUI(gr.frac);
          if (t >= rideDur + rippleDur) {
            introDone = true;
            growthUI.classList.remove('mg-intro'); // 涟漪扩散完再亮出提示语
          }
        } else {
          pos = posEnd;
        }
        const p = curve.getPointAt(Math.min(0.999, Math.max(0.001, pos)));
        const tan = curve.getTangentAt(Math.min(0.999, Math.max(0.001, pos))).normalize();
        train.position.set(p.x, trackY(p.x, p.z) + 0.42, p.z);
        train.position.x += Math.sin(t * 2.2) * 0.08;
        // 局部坐标系直接算朝向（+Z 对齐切线）：lookAt 会把局部坐标当世界坐标，
        // 拖拽旋转（world.rotation.y ≠ 0）时火车朝向会随视角乱转
        train.rotation.y = Math.atan2(tan.x, tan.z);
        train.updateMatrixWorld();
        // 前进（本地 +Z）对应车轮绕 X 轴正转（接触点在后、轮顶向前）
        const arc = (pos - lastPos) * curveLen;
        lastPos = pos;
        driverAngle += arc / trainBuild.driverR;
        trainBuild.drivers.forEach((w) => { w.rotation.x = driverAngle; });
        coasterAngle += arc / trainBuild.coasterR;
        trainBuild.coasters.forEach((w) => { w.rotation.x = coasterAngle; });
        // 两侧连杆随曲柄销平移（三对动轮同相位，连杆始终与车轴平行）
        trainBuild.rods.forEach((rod) => {
          rod.position.y = trainBuild.rodBase.y + trainBuild.rodRadius * Math.cos(driverAngle);
          rod.position.z = trainBuild.rodBase.z + trainBuild.rodRadius * Math.sin(driverAngle);
        });

        // 列车长看山：世界坐标 → 屏幕坐标投影跟随（距离越远显示越小，背面时隐藏）
        const mv = _mascotV.copy(trainBuild.mascot).applyMatrix4(train.matrixWorld);
        const pv = mv.clone().project(camera);
        if (pv.z < 1) {
          mascotImg.style.display = 'block';
          mascotImg.style.left = `${((pv.x * 0.5 + 0.5) * canvas.clientWidth).toFixed(1)}px`;
          mascotImg.style.top = `${((-pv.y * 0.5 + 0.5) * canvas.clientHeight).toFixed(1)}px`;
          const dist = camera.position.distanceTo(mv);
          const sc = Math.max(0.4, Math.min(1.1, 360 / dist));
          mascotImg.style.transform = `translate(-50%,-100%) scale(${sc.toFixed(3)})`;
        } else {
          mascotImg.style.display = 'none';
        }

        const smokeBase = train.localToWorld(_smokeV.copy(trainBuild.smoke));
        puffs.forEach((puff, i) => {
          const phase = (t * 0.5 + i / puffs.length) % 1;
          puff.visible = true;
          puff.position.copy(smokeBase);
          puff.position.x += Math.sin(phase * Math.PI) * (1.5 + i);
          puff.position.y += phase * 4;
          puff.material.opacity = 0.6 * (1 - phase);
          puff.scale.setScalar(0.9 + i * 0.22 + phase * 1.4);
        });

        // 站点小屋炊烟
        smokeOut.forEach((s) => {
          const phase = (t * 0.22 + s.phase) % 1;
          s.mesh.visible = true;
          s.mesh.position.set(s.base.x + Math.sin(phase * 5) * 0.5, s.base.y + phase * 4.5, s.base.z);
          s.mesh.material.opacity = 0.45 * (1 - phase);
          s.mesh.scale.setScalar(0.7 + phase * 1.6);
        });

        // 小鸭漂流
        ducks.forEach((d) => {
          const tt = (d.base + t * d.speed) % 1;
          const dp = river.curve.getPointAt(tt);
          const dtan = river.curve.getTangentAt(tt);
          d.grp.position.set(dp.x + dtan.z * d.off, 0.5 + Math.sin(t * 2 + d.base * 10) * 0.08, dp.z - dtan.x * d.off);
          d.grp.rotation.y = Math.atan2(dtan.x, dtan.z); // 同火车：局部朝向，避免随视角旋转乱转
        });

        const arr = particles.geometry.attributes.position;
        if (season.key === '夏') {
          for (let i = 0; i < arr.count; i += 1) {
            arr.setY(i, 8 + Math.sin(t * 0.8 + i) * 3 + (i % 7));
          }
        } else {
          for (let i = 0; i < arr.count; i += 1) {
            let y = arr.getY(i) - (season.key === '冬' ? 0.22 : 0.14);
            const x = arr.getX(i) + Math.sin(t + i) * 0.03;
            if (y < 0.5) y = 70;
            arr.setY(i, y);
            arr.setX(i, x);
          }
        }
        arr.needsUpdate = true;

        world.rotation.y = rotY + Math.sin(t * 0.12) * 0.03;
        placeCamera();

        renderer.render(scene, camera);
      }
      animate();

      cleanup = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener('pointerup', onUp);
        renderer.dispose();
        matCache = new Map();
        canvas.innerHTML = '';
        canvas.parentElement?.querySelectorAll('.train-mascot').forEach((n) => n.remove());
      };

      const caption = page.querySelector('#map-caption');
      if (caption) {
        const previewNote = seasonOverride ? '（季节预览）' : '';
        const bridgeNote = crossings.length ? ` · 🌉 木拱桥 ${crossings.length} 座` : '';
        caption.textContent = `${SEASON_ICONS[season.key]} ${season.key}季黏土沙盘${previewNote}（默认按系统月份切换，${season.particleName}） · 路线：${stations.map((st) => st.place).join(' → ')}${bridgeNote} · 🌱 沙盘生长 ${pctTarget}%（学习/笔记/测验/复盘，每站四格） · 点击站台看这一站的知乎内容 · 拖拽旋转 / ${isCoarse() ? '双指捏合缩放' : '滚轮缩放'}`;
      }
    })
    .catch((err) => {
      // 绝不允许地图页白屏（P2）：three.js 加载/初始化失败时回退静态 2D SVG 路线图
      console.warn('[map] three.js 场景构建失败，回退 2D 路线图:', err?.message || err);
      canvas.innerHTML = svgRouteFallback(route, plan, session);
    });
}

/* ---- 2D SVG 路线图（three.js 不可用时的兜底，保证地图页永远有内容） ---- */
function svgRouteFallback(route, plan, session) {
  const stations = route.stations;
  const W = 900;
  const rowH = 78;
  const H = stations.length * rowH + 40;
  const rows = stations
    .map((st, i) => {
      const stage = plan.stages.find((s) => s.id === st.stageId);
      const prog = stationProgress(plan, session, stage?.id);
      const meta = stationGrowthMeta(stage, prog);
      const color = '#' + meta.color.toString(16).padStart(6, '0');
      const label = prog > 0 && prog < 100 ? `${meta.label} ${prog}%` : meta.label;
      return `
      <g>
        <line x1="46" y1="${i * rowH + 40}" x2="46" y2="${(i + 1) * rowH + 40}" stroke="#b98a5e" stroke-width="4" ${i === stations.length - 1 ? 'opacity="0"' : ''} />
        <circle cx="46" cy="${i * rowH + 40}" r="14" fill="${color}" />
        <text x="46" y="${i * rowH + 45}" text-anchor="middle" font-size="13" font-weight="bold" fill="#fff">${i + 1}</text>
        <text x="74" y="${i * rowH + 34}" font-size="16" font-weight="bold" fill="#5a3e2b">${esc(st.place)} · ${esc(st.stageName)}</text>
        <text x="74" y="${i * rowH + 56}" font-size="13" fill="${color}">${esc(label)}</text>
      </g>`;
    })
    .join('');
  return `
    <div style="padding:16px;background:#fbf1e3;border-radius:12px;">
      <div style="color:#8a6a52;font-size:12.5px;margin-bottom:8px;">⚠️ 3D 沙盘暂时不可用，已切换 2D 路线图（学习不受影响）</div>
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;display:block;">
        <rect x="0" y="0" width="${W}" height="${H}" rx="12" fill="#fbf1e3" />
        ${rows}
      </svg>
    </div>`;
}

/* ---- 打卡弹窗：预览照片 + 一句话 memo → 收进相册 ---- */
function openShotDialog(page, route, plan, dataUrl, season, completed) {
  const total = route.stations.length;
  const defaultMemo = `${season.key}季 · 云游${route.province} · 已完成 ${completed}/${total} 站`;
  const mask = el(`
    <div class="modal-mask">
      <div class="modal" style="max-width:620px;">
        <div class="modal-head"><b>📸 打卡这一刻</b><button class="modal-close" title="关闭">✕</button></div>
        <img src="${dataUrl}" style="width:100%;border-radius:10px;" alt="沙盘打卡" />
        <div class="field" style="margin-top:10px;">
          <label>写下此刻的一句话</label>
          <input id="shot-memo" value="${esc(defaultMemo)}" />
        </div>
        <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px;">
          <button class="btn" id="shot-cancel">重拍</button>
          <button class="btn btn-primary" id="shot-save">收进相册</button>
        </div>
      </div>
    </div>`);
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('.modal-close').addEventListener('click', close);
  mask.querySelector('#shot-cancel').addEventListener('click', close);
  mask.addEventListener('click', (e) => {
    if (e.target === mask) close();
  });
  mask.querySelector('#shot-save').addEventListener('click', async () => {
    const memo = mask.querySelector('#shot-memo').value.trim() || defaultMemo;
    const btn = mask.querySelector('#shot-save');
    btn.disabled = true;
    try {
      await api.albumSave({
        title: `${season.key}季 · 云游${route.province}`,
        memo,
        season: season.key,
        image: dataUrl
      });
      close();
      toast('已收进相册 📷 快去相册页看看吧', 'ok');
    } catch (err) {
      btn.disabled = false;
      toast(err.message || '保存失败', 'err');
    }
  });
}
