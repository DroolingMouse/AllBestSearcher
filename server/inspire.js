// 热榜探索：模糊方向 → AI 检索词 + 知乎搜索/热榜并行 → AI 策展学习方向卡片
// 整体结果按方向缓存 24h；AI/搜索/热榜失败分级降级
import { chatJSON, AIError } from './deepseek.js';
import { personaSystem, inspireQueriesPrompt, inspireCuratePrompt } from './prompts.js';
import { zhihuSearch, hotList } from './zhihu.js';
import { getSearchCache, setSearchCache } from './store.js';

const TTL = 24 * 3600 * 1000;

// 候选归并去重（跨热榜与搜索）
function collectCandidates(lists) {
  const seen = new Set();
  const out = [];
  for (const items of lists) {
    for (const it of items || []) {
      const key = String(it.url || it.title || '').split('?')[0];
      if (!it.title || seen.has(key)) continue;
      seen.add(key);
      out.push({
        title: String(it.title).slice(0, 80),
        url: String(it.url || ''),
        summary: String(it.summary || '').slice(0, 100),
        source: it.source
      });
    }
  }
  return out.slice(0, 24);
}

export async function inspireDirections(direction) {
  const dir = String(direction || '').trim().slice(0, 60);
  const cacheKey = `inspire:${dir}`;
  const cached = getSearchCache(cacheKey);
  if (cached && Date.now() - cached.created_at < TTL) {
    try {
      const parsed = JSON.parse(cached.payload);
      if (Array.isArray(parsed) && parsed.length) return { status: 'ok', items: parsed };
    } catch {
      /* 缓存损坏则重新生成 */
    }
  }

  // 1. AI 把模糊方向翻译成检索词（失败则直接用原方向检索）
  let queries = [dir];
  try {
    const out = await chatJSON({
      system: personaSystem('方向策划', '把模糊的学习方向翻译成真实学习者的检索说法。只输出 json。'),
      user: inspireQueriesPrompt({ direction: dir }),
      temperature: 0.6,
      timeoutMs: 60000
    });
    const qs = (Array.isArray(out.queries) ? out.queries : [])
      .map((q) => String(q || '').trim().slice(0, 30))
      .filter(Boolean)
      .slice(0, 3);
    if (qs.length) queries = qs;
  } catch {
    /* 用原方向兜底 */
  }

  // 2. 并行检索：热榜 + 各检索词的知乎搜索
  const results = await Promise.allSettled([
    hotList(15),
    ...queries.map((q) => zhihuSearch(q, { count: 6 }))
  ]);
  const lists = results.filter((r) => r.status === 'fulfilled').map((r) => r.value.items);
  const failed = results.filter((r) => r.status === 'rejected');
  if (lists.length === 0) {
    throw failed[0]?.reason || new AIError('知乎接口暂时不可用，请稍后再试');
  }
  const candidates = collectCandidates(lists);
  if (candidates.length === 0) {
    return { status: 'empty', items: [], message: '这次没有翻到合适的学习内容，换个说法（更具体一点）再试试？' };
  }

  // 3. AI 策展：挑出值得学的方向卡片
  const cur = await chatJSON({
    system: personaSystem('学习方向策展人', '从知乎内容里为用户挑选值得学习的方向。只输出 json。'),
    user: inspireCuratePrompt({ direction: dir, candidates }),
    temperature: 0.4,
    timeoutMs: 60000
  });
  const byTitle = new Map(candidates.map((c) => [c.title, c]));
  const items = (Array.isArray(cur.items) ? cur.items : [])
    .filter((it) => it?.title && it?.goal)
    .map((it) => {
      const title = String(it.title).slice(0, 80);
      const base =
        byTitle.get(title) ||
        candidates.find((c) => title.includes(c.title) || c.title.includes(title));
      return {
        title,
        url: String(it.url || base?.url || ''),
        why: String(it.why || '').slice(0, 100),
        goal: String(it.goal || '').slice(0, 40),
        source: base?.source || 'zhihu'
      };
    })
    .slice(0, 6);
  if (items.length === 0) {
    return { status: 'empty', items: [], message: '没挑出合适的学习方向，换个更具体的说法再试试？' };
  }

  setSearchCache(cacheKey, JSON.stringify(items));
  return { status: 'ok', items };
}
