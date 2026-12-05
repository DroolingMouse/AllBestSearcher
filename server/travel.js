// 毕业旅行攻略：学习全流程完成后，把「云游」过的学习路线写成一条真实可出发的旅行路线。
// 知乎搜索取各站的景点 / 美食经验与全省的路线交通 → AI 只依据这些材料编排每日行程（每条推荐都带来源编号）。
// 这是学习地图的收官激励：沙盘上开过的火车，现在可以开到现实里。
import { chatJSON, AIError } from './deepseek.js';
import { personaSystem, travelGuidePrompt } from './prompts.js';
import { zhihuSearch, globalSearch, isZhihuConfigured } from './zhihu.js';
import { getFingerprint } from './fingerprint.js';

const SCOPE_LABEL = { spot: '景点攻略', food: '美食', route: '路线交通', practical: '官方信息' };
const STOP_TYPES = ['景点', '美食', '体验', '住宿'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 去掉模型爱加的「站名：」前缀（站名先做正则转义）
function stripStationPrefix(text, place) {
  const escaped = place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`^${escaped}[：:]\\s*`), '').trim();
}

// 相邻请求留出间隔；遇到限流（30001）退避 1.5 秒只重试一次，仍失败就如实记下原因
async function searchWithRetry(fn, arg, opts) {
  try {
    return await fn(arg, opts);
  } catch (err) {
    if (err?.code !== 30001) throw err;
    await sleep(1500);
    return fn(arg, opts);
  }
}
const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// 检索：每站 2 组查询（景点攻略 / 美食）+ 全省 1 组路线交通 + 全网 1 组官方信息。
// 顺序执行不并发（避免触发平台频次限制），单组失败不影响整体；同一条内容按去参链接去重
async function collectMaterials(plan, route, userId) {
  const queries = [];
  // TODO(12-05)：oauth 轨启用后，优先采用用户关注答主的内容——把 followees 答主名拼进检索词，
  // 并在材料上标 followee 字段，攻略条目显示「这条来自你关注的 @XXX」。
  // 依赖 getFingerprint(userId)?.source === 'oauth' 的真实收藏/关注数据；manual 轨不启用（自填的答主不可信）。
  const fingerprint = getFingerprint(userId);
  const followees =
    fingerprint?.source === 'oauth' && Array.isArray(fingerprint.followees) ? fingerprint.followees.slice(0, 3) : [];
  for (const st of route.stations) {
    const followHint = followees.length ? ` ${followees[0]}` : '';
    queries.push({ scope: 'spot', place: st.place, q: `${st.place} 旅游攻略 必去景点 推荐${followHint}` });
    queries.push({ scope: 'food', place: st.place, q: `${st.place} 美食 必吃 推荐` });
  }
  queries.push({ scope: 'route', place: route.province, q: `${route.province} 自由行 旅游路线 交通 攻略` });
  const materials = [];
  const seen = new Set();
  const stats = { queries: queries.length + 1, fetched: 0, failed: [] };
  const push = (scope, place, items) => {
    for (const it of items) {
      const key = String(it.url || '').split('?')[0];
      if (!key || seen.has(key)) continue;
      seen.add(key);
      materials.push({ scope, scopeLabel: SCOPE_LABEL[scope], place, title: str(it.title, 120), url: it.url, author: it.author, votes: it.votes, summary: str(it.summary, 300) });
      stats.fetched += 1;
    }
  };
  for (const item of queries) {
    await sleep(700);
    try {
      const out = await searchWithRetry(zhihuSearch, item.q, { count: 6 });
      push(item.scope, item.place, out.items);
    } catch (err) {
      stats.failed.push(`${item.q}：${err?.message || err}`);
    }
  }
  try {
    await sleep(700);
    const out = await searchWithRetry(globalSearch, `${route.province} 旅游 最佳季节 门票 预约 官方`, { count: 5 });
    push('practical', route.province, out.items);
  } catch (err) {
    stats.failed.push(`${route.province} 官方信息：${err?.message || err}`);
  }
  materials.forEach((m, i) => { m.idx = i + 1; });
  return { materials, stats };
}

// 归一化 AI 输出：按站点顺序对齐每一天，丢弃没有名字或没有来源的推荐，只保留被引用到的来源
function normalizeGuide(out, plan, route, materials, stats) {
  const days = (Array.isArray(out.days) ? out.days : [])
    .slice(0, route.stations.length)
    .map((d, i) => {
      const st = route.stations[i];
      // 只接受该站（或全省 / 官方）材料的编号：模型偶尔会把天数当成编号，这里兜底
      const allowed = new Set(materials.filter((m) => m.place === st.place || m.scope === 'route' || m.scope === 'practical').map((m) => m.idx));
      return {
      day: i + 1,
      station: st.place,
      stage: st.stageName,
      slogan: stripStationPrefix(str(d?.slogan, 40), st.place),
      echo: str(d?.echo, 200),
      stops: (Array.isArray(d?.stops) ? d.stops : [])
        .slice(0, 6)
        .map((s) => ({
          name: str(s?.name, 40),
          type: STOP_TYPES.includes(s?.type) ? s.type : '体验',
          why: str(s?.why, 200),
          tip: str(s?.tip, 200),
          refs: [...new Set((Array.isArray(s?.refs) ? s.refs : []).map((r) => Number(r)))]
            .filter((n) => Number.isInteger(n) && materials[n - 1] && allowed.has(n))
            .slice(0, 3)
        }))
        .filter((s) => s.name)
      };
    })
    .filter((d) => d.stops.length);
  const used = new Set();
  days.forEach((d) => d.stops.forEach((s) => s.refs.forEach((r) => used.add(r))));
  let sources = materials.filter((m) => used.has(m.idx));
  if (!sources.length) sources = [...materials].sort((a, b) => (b.votes || 0) - (a.votes || 0)).slice(0, 10);
  return {
    province: route.province,
    title: str(out.title, 60) || `${route.province}毕业旅行攻略`,
    lead: str(out.lead, 500),
    days,
    practical: (Array.isArray(out.practical) ? out.practical : []).slice(0, 6).map((p) => str(p, 200)).filter(Boolean),
    closing: str(out.closing, 400),
    sources: sources.map((m) => ({ idx: m.idx, title: m.title, url: m.url, author: m.author, votes: m.votes, scope: m.scope, place: m.place })),
    stats
  };
}

export async function buildTravelGuide(plan, route, userId = '') {
  if (!isZhihuConfigured()) throw new AIError('未配置知乎开放平台密钥，暂时无法检索攻略');
  const { materials, stats } = await collectMaterials(plan, route, userId);
  if (materials.length === 0) throw new AIError('知乎攻略检索暂时不可用，请稍后再试');
  const out = await chatJSON({
    system: personaSystem('毕业旅行规划师', '把用户云游过的学习路线写成一条真实可出发的旅行攻略，只依据检索到的材料推荐。只输出 json。'),
    user: travelGuidePrompt({ plan, route, materials }),
    temperature: 0.5,
    timeoutMs: 180000
  });
  const guide = normalizeGuide(out, plan, route, materials, stats);
  if (!guide.days.length) throw new AIError('这次检索到的攻略材料不够，看山写不出靠谱的行程，请稍后再试');
  return guide;
}
