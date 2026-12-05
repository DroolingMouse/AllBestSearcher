// 知识指纹：用户的知识画像 / 兴趣指纹，用于个性化校准（诊断开场、地图地貌、攻略个性化）。
// 定位铁律：指纹是画像不是教材——绝不作为主线内容源，全程可选。
// 双轨设计的「消费侧」统一出口：下游功能只调 getFingerprint()，不关心指纹来自
// manual（手工录入，本阶段主力）还是 oauth（12-05 开赛后的真实授权拉取）。
// source='none'（无指纹）时返回 null，所有下游按无指纹路径运行，不得报错或阻塞。
import { getFingerprintRow, saveFingerprint, deleteFingerprint, getFlag as storeGetFlag, setFlag as storeSetFlag } from './store.js';

const LEVELS = ['零基础', '入门', '初级', '中级', '进阶'];
const STYLES = ['长文推导', '图解速览', '动手实操', '案例拆解', '跟热点看门道'];

// 归一化指纹结构：{domains:[{name,weight,evidence}], depth:{领域:水平}, style, followees:[]}
export function normalizeFingerprint(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const domainList = (Array.isArray(src.domains) ? src.domains : [])
    .map((d) => {
      if (typeof d === 'string') return { name: d, weight: 1, evidence: '用户自述' };
      const name = String(d?.name || '').trim().slice(0, 30);
      if (!name) return null;
      const weight = Math.max(0, Math.min(1, Number(d?.weight) || 0.5));
      return { name, weight, evidence: String(d?.evidence || '').slice(0, 60) };
    })
    .filter(Boolean)
    .slice(0, 8);
  const depth = {};
  for (const [k, v] of Object.entries(src.depth && typeof src.depth === 'object' ? src.depth : {})) {
    const key = String(k).trim().slice(0, 30);
    if (!key) continue;
    depth[key] = LEVELS.includes(v) ? v : '入门';
  }
  return {
    domains: domainList,
    depth,
    style: STYLES.includes(src.style) ? src.style : String(src.style || '').slice(0, 20),
    followees: (Array.isArray(src.followees) ? src.followees : [])
      .map((f) => String(f || '').replace(/^@/, '').trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 20)
  };
}

// 统一消费口：无指纹返回 null；有指纹返回 {source, status, domains, depth, style, followees, updatedAt}
export function getFingerprint(userId) {
  if (!userId) return null;
  let row;
  try {
    row = getFingerprintRow(userId);
  } catch {
    return null; // 表还没建（老库未重启迁移）等情况：按无指纹路径运行
  }
  if (!row) return null;
  try {
    const fp = normalizeFingerprint(JSON.parse(row.payload_json));
    return {
      source: row.source === 'oauth' ? 'oauth' : 'manual',
      status: 'ok',
      ...fp,
      updatedAt: row.updated_at
    };
  } catch {
    return null; // payload 损坏按无指纹处理，不阻塞任何功能
  }
}

export function saveUserFingerprint(userId, source, normalized) {
  saveFingerprint(userId, source === 'oauth' ? 'oauth' : 'manual', normalized);
}

export function removeFingerprint(userId) {
  deleteFingerprint(userId);
}

// 源头文案（仅文案差异，逻辑不变）：manual=「兴趣领域」，oauth=「收藏夹」
function sourceNoun(fp) {
  return fp.source === 'oauth' ? '知乎收藏夹' : '兴趣领域';
}

// 注入提示词的指纹摘要（诊断开场 / 逐轮注入共用；控制体量，最多 5 个领域）
export function fingerprintSummaryText(fp) {
  if (!fp) return '';
  const domains = fp.domains
    .slice(0, 5)
    .map((d) => `${d.name}${d.weight >= 0.66 ? '（关注很多）' : d.weight <= 0.34 ? '（略有兴趣）' : ''}`)
    .join('、');
  if (!domains) return '';
  const depth = Object.entries(fp.depth)
    .slice(0, 5)
    .map(([k, v]) => `${k}：${v}`)
    .join('，');
  const lines = [
    `【用户知识指纹（来源：${fp.source === 'oauth' ? '知乎收藏夹授权' : '用户手工录入'}，真实数据，可直接自然引用）】`,
    `感兴趣的${sourceNoun(fp)}：${domains}`,
    depth ? `自评水平：${depth}` : '',
    fp.style ? `学习风格偏好：${fp.style}` : '',
    fp.followees?.length ? `关注的知乎答主：@${fp.followees.slice(0, 5).join('、@')}` : ''
  ].filter(Boolean);
  return lines.join('\n');
}

// 地图地貌提示（P1-3）：返回可开垦 / 雾区两类领域名。
// 关注多（weight 高）+ 掌握度深 → 已开垦农田；关注多 + 水平浅 → 雾区（想去但没去过的地方）。
// 无指纹返回 null（地图回退到进度着色，不白屏不全荒）。
export function fingerprintTerrainHint(fp) {
  if (!fp || !fp.domains?.length) return null;
  const farmland = [];
  const fog = [];
  for (const d of fp.domains.slice(0, 6)) {
    if (d.weight < 0.3) continue; // 关注太少的领域不上地貌
    const level = fp.depth[d.name] || '';
    const deep = ['中级', '进阶'].includes(level);
    (deep ? farmland : fog).push(d.name);
  }
  return { farmland, fog, style: fp.style || '' };
}

/* ---------------- 兴趣素材包（Clarify 层的个性化弹药库） ----------------
   OAuth 原始数据（收藏标题/关注答主）在归纳指纹后即弃，但 Clarify 生成候选方向时需要
   引用具体素材（"你收藏过《…》""你关注的 @XX 就做这个方向"）。因此归纳时同步蒸馏一份
   标题级素材包落 user_flags（不含正文/链接，最小化留存）；manual 轨从用户粘贴标题构建。 */

// 从 OAuth 原始数据蒸馏素材包（字段名以 fetchUserFingerprintRaw 的返回为准）
export function extractInterestMaterial(raw) {
  const favTitles = [];
  for (const it of Array.isArray(raw?.favorites) ? raw.favorites : []) {
    const t = String(it?.Title || it?.title || '').trim();
    if (t) favTitles.push(t.slice(0, 60));
  }
  const favlists = (Array.isArray(raw?.favlists) ? raw.favlists : [])
    .map((f) => String(f?.Title || f?.title || '').trim())
    .filter(Boolean)
    .slice(0, 5);
  const followees = (Array.isArray(raw?.followees) ? raw.followees : [])
    .map((f) => ({
      name: String(f?.Fullname || f?.name || '').trim().slice(0, 30),
      headline: String(f?.Headline || f?.headline || '').trim().slice(0, 40)
    }))
    .filter((f) => f.name)
    .slice(0, 10);
  return { favTitles: [...new Set(favTitles)].slice(0, 10), favlists, followees, extractedAt: new Date().toISOString() };
}

export function saveInterestMaterial(userId, material) {
  try {
    storeSetFlag(userId, 'interest_material', JSON.stringify(material || {}));
  } catch {
    /* 素材包留存失败不影响主流程 */
  }
}

// 读取素材包；无留存时回退：用指纹 domains+evidence 充当素材（title 位置放领域画像）
export function getInterestMaterial(userId) {
  try {
    const raw = storeGetFlag(userId, 'interest_material');
    if (raw) {
      const mat = JSON.parse(raw);
      if (mat && (mat.favTitles?.length || mat.followees?.length || mat.favlists?.length)) return mat;
    }
  } catch {
    /* 解析失败按无素材处理 */
  }
  const fp = getFingerprint(userId);
  if (fp?.domains?.length) {
    return {
      favTitles: [],
      favlists: [],
      followees: [],
      domains: fp.domains.map((d) => ({ name: d.name, weight: d.weight, evidence: d.evidence })),
      fromFingerprintFallback: true,
      extractedAt: fp.updatedAt || null
    };
  }
  return null;
}
