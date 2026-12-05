// 阶段级知乎检索：AI 构建带目标工具限定词的检索词（防跨工具污染——学 Solidworks 不能搜出 Blender），
// 再调用知乎/全网搜索。结果沿用 zhihu.js 的 24h 缓存层；检索词本身也按「阶段+目标」缓存 24h。
import { chatJSON } from './deepseek.js';
import { personaSystem, stageSearchQueriesPrompt } from './prompts.js';
import { zhihuSearch, globalSearch } from './zhihu.js';
import { getSearchCache, setSearchCache } from './store.js';

const QUERY_TTL_MS = 24 * 3600 * 1000;

// AI 生成阶段检索词：每组都必须带目标里的核心工具词，杜绝「三维建模」这类跨工具泛化词
export async function stageSearchQueries(stage, goal) {
  const stageName = String(stage?.name || '').trim().slice(0, 30);
  const goalText = String(goal?.text || '').trim().slice(0, 120);
  const key = `stage_queries:${stageName}:${goalText}`;
  const cached = getSearchCache(key);
  if (cached && Date.now() - cached.created_at < QUERY_TTL_MS) {
    try {
      const parsed = JSON.parse(cached.payload);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch {
      /* 缓存损坏则重新生成 */
    }
  }

  let queries = [];
  try {
    const out = await chatJSON({
      system: personaSystem('检索词策划', '把学习阶段翻译成真实学习者会搜的、带工具限定词的知乎检索词。只输出 json。'),
      user: stageSearchQueriesPrompt({
        stageName,
        goalText,
        topics: (stage?.topics || []).map((t) => t.name).slice(0, 8)
      }),
      temperature: 0.4,
      timeoutMs: 60000
    });
    queries = (Array.isArray(out.queries) ? out.queries : [])
      .map((q) => String(q || '').trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 3);
  } catch {
    /* AI 失败走启发式 */
  }
  if (queries.length === 0) {
    // 启发式兜底：仍带目标前缀（前 12 字通常含工具词），绝不用裸阶段名
    queries = [`${goalText.slice(0, 12)} ${stageName}`.trim()];
  }
  setSearchCache(key, JSON.stringify(queries));
  return queries;
}

// 单阶段资源检索：知乎（前 2 组查询）+ 全网（第 1 组查询），跨查询去重
export async function fetchStageResources(stage, goal) {
  const queries = await stageSearchQueries(stage, goal);
  const parts = [];
  const failed = [];
  for (const q of queries.slice(0, 2)) {
    try {
      parts.push(await zhihuSearch(q, { count: 5 }));
    } catch (err) {
      failed.push(err?.message || '知乎搜索失败');
    }
  }
  try {
    parts.push(await globalSearch(queries[0], { count: 4 }));
  } catch (err) {
    failed.push(err?.message || '全网搜索失败');
  }

  const seen = new Set();
  const items = parts
    .flatMap((p) => p.items)
    .filter((it) => {
      const key = it.url.split('?')[0];
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);

  const degraded = parts.some((p) => p.status !== 'ok');
  let status = 'ok';
  if (items.length === 0) {
    status = failed.length > 0 && degraded ? 'unavailable' : 'empty';
  } else if (degraded) {
    status = 'degraded';
  }
  return {
    status,
    items,
    cachedAt: parts.length ? Math.max(...parts.map((p) => Number(p.cachedAt) || 0)) : null,
    message: failed[0] || ''
  };
}

// 规划流水线钩子：为整条路径的所有阶段批量检索（并发 ≤2），结果写入 stage.zhihu，
// 并把真实知乎条目回填进 stage.resources（结构化对象 + 原资源类型名字符串混排，前端两种都渲染）
// v2：与 routes.js 的 ZHIHU_RES_VERSION 对应——检索词带工具限定词后的结果版本
const ZHIHU_RES_VERSION = 'v2-tool-queries';
const RESOURCES_MAX_LINKS = 3;
const ZHIHU_URL_RE = /^https?:\/\/(?:www\.)?zhihu\.com\//;

// 真实知乎条目 → 结构化资源对象（P0-2：models 只输出类型名，具体链接一律由这里检索回填）
function backfillStageResources(stage, res) {
  const typeNameList = (Array.isArray(stage.resources) ? stage.resources : [])
    .filter((r) => typeof r === 'string')
    .slice(0, 4);
  const links = (res.items || [])
    .filter((it) => ZHIHU_URL_RE.test(String(it.url || '')))
    .slice(0, RESOURCES_MAX_LINKS)
    .map((it) => ({
      type: 'zhihu',
      title: it.title,
      url: it.url,
      author: it.author || '',
      votes: it.votes || 0,
      summary: it.summary || '',
      authorityLabel: it.authorityLabel || ''
    }));
  if (links.length === 0) {
    // 回填失败/无结果：保留原类型名并如实标记，绝不静默吞错、绝不放伪链接
    stage.resources = typeNameList;
    stage.resourcesStatus = 'unfilled';
    console.warn(`[zhihu] 阶段「${stage.name}」resources 未回填（status=${res.status}），保留资源类型名`);
    return;
  }
  stage.resources = [...links, ...typeNameList];
  stage.resourcesStatus = 'ok';
}

// 检索抛异常时同样如实标记（resources 此时必为纯类型名，无需清洗）
function markResourcesUnfilled(stage) {
  stage.resourcesStatus = 'unfilled';
}

export async function enrichPlanResources(session) {
  if (!session?.plan?.stages) return;
  const goal = session.goal;
  const stages = session.plan.stages;
  let cursor = 0;
  async function worker() {
    while (cursor < stages.length) {
      const stage = stages[cursor++];
      try {
        const res = await fetchStageResources(stage, goal);
        stage.zhihu = {
          ...res,
          v: ZHIHU_RES_VERSION,
          updatedAt: new Date().toISOString()
        };
        backfillStageResources(stage, res);
      } catch (err) {
        console.warn(`[zhihu] 阶段「${stage.name}」资源检索失败: ${err?.message}`);
        stage.zhihu = { status: 'unavailable', items: [], cachedAt: null, message: err?.message || '', updatedAt: new Date().toISOString() };
        markResourcesUnfilled(stage);
      }
    }
  }
  await Promise.all([worker(), worker()]);
}
