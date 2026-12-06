// 存储层：SQLite（node:sqlite 内置模块，零原生编译依赖）
// 三张表：users / tokens / plans（多计划：每用户可有多条学习计划，一行一计划）
// 首次启动自动迁移旧版 JSON 文件（auth.json + sessions/*.json）
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 数据目录可用 ZHIDAO_DATA_DIR 覆盖：本地起多份实例 / 冒烟测试 / 演示前切干净库时用，默认仍是 <项目>/data
const DATA_DIR = process.env.ZHIDAO_DATA_DIR ? path.resolve(process.env.ZHIDAO_DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'zhidao.db');

let db;

function open() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      nickname TEXT DEFAULT '',
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'diagnosing',
      title TEXT DEFAULT '',
      goal_json TEXT DEFAULT '{}',
      chat_json TEXT DEFAULT '[]',
      diagnosis_json TEXT,
      plan_json TEXT,
      notes_json TEXT DEFAULT '{}',
      quizzes_json TEXT DEFAULT '[]',
      reviews_json TEXT DEFAULT '[]',
      experiences_json TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_plans_user ON plans(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS user_flags (
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
    );
    CREATE TABLE IF NOT EXISTS search_cache (
      cache_key TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS album_photos (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      title TEXT DEFAULT '',
      memo TEXT DEFAULT '',
      season TEXT DEFAULT '',
      image TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_album_user ON album_photos(user_id, created_at);
    CREATE TABLE IF NOT EXISTS user_fingerprint (
      user_id TEXT PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'manual',
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  // 旧库增量迁移：users 表补 zhihu_open_id / zhihu_identity 列（可空；重复执行无害）
  try {
    db.exec('ALTER TABLE users ADD COLUMN zhihu_open_id TEXT DEFAULT NULL;');
  } catch {
    /* 列已存在 */
  }
  try {
    db.exec('ALTER TABLE users ADD COLUMN zhihu_identity TEXT DEFAULT NULL;');
  } catch {
    /* 列已存在 */
  }
  try {
    // 知乎身份键（hash_id/uid 字符串）→ 应用账号：一个知乎身份只绑一个账号（数据库层兜底）
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_zhihu_identity ON users(zhihu_identity) WHERE zhihu_identity IS NOT NULL;');
  } catch (err) {
    // 建不出来多半是历史数据里已有重复身份（如旧缺陷把同一身份写进了多个账号）：
    // 不能静默吞掉，否则重复身份会一直存在且没有数据库层兜底
    console.warn('[store] zhihu_identity 唯一索引创建失败（疑似历史重复数据，请排查 users 表）:', err?.message);
  }
  try {
    db.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT DEFAULT NULL;');
  } catch {
    /* 列已存在 */
  }
  migrateLegacyJson();
  return db;
}

/* ---------------- 用户 ---------------- */

export function findUserByUsername(username) {
  const target = String(username).trim().toLowerCase();
  return (
    open()
      .prepare('SELECT * FROM users WHERE lower(username) = ?')
      .get(target) || null
  );
}

export function findUserById(id) {
  return open().prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

export function insertUser({ id, username, nickname, salt, hash, createdAt }) {
  open()
    .prepare('INSERT INTO users (id, username, nickname, salt, hash, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, username, nickname, salt, hash, createdAt);
}

export function publicUser(row) {
  if (!row) return null;
  return { id: row.id, username: row.username, nickname: row.nickname || '', createdAt: row.created_at, avatarUrl: row.avatar_url || '' };
}

// 知乎 OAuth 头像（登录/绑定回调随 profile 写入；只存 URL，不落图片二进制）
export function setUserAvatar(userId, url) {
  const v = String(url || '').trim();
  if (!v) return;
  open().prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(v.slice(0, 400), userId);
}

/* ---------------- 令牌 ---------------- */

export function saveToken(token, userId, expiresAt) {
  open().prepare('INSERT OR REPLACE INTO tokens (token, user_id, expires_at) VALUES (?,?,?)').run(token, userId, expiresAt);
}

export function getTokenRecord(token) {
  return open().prepare('SELECT * FROM tokens WHERE token = ?').get(token) || null;
}

export function removeToken(token) {
  open().prepare('DELETE FROM tokens WHERE token = ?').run(token);
}

export function pruneExpiredTokens() {
  open().prepare('DELETE FROM tokens WHERE expires_at < ?').run(Date.now());
}

/* ---------------- 学习计划（多计划） ---------------- */

const PLAN_COLS = `id, user_id, status, title, goal_json, chat_json, diagnosis_json,
  plan_json, notes_json, quizzes_json, reviews_json, experiences_json, created_at, updated_at`;

function rowToSession(row) {
  const parse = (t, fallback) => {
    try {
      return t ? JSON.parse(t) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    goal: parse(row.goal_json, {}),
    diagnosisChat: parse(row.chat_json, []),
    diagnosis: parse(row.diagnosis_json, null),
    plan: parse(row.plan_json, null),
    notes: parse(row.notes_json, {}),
    quizzes: parse(row.quizzes_json, []),
    reviews: parse(row.reviews_json, []),
    experiences: parse(row.experiences_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

// 把数据库行还原为业务层使用的“会话对象”
export function sessionFromRow(row) {
  return rowToSession(row);
}

export function createPlan(session) {
  open()
    .prepare(
      `INSERT INTO plans (${PLAN_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      session.id, session.userId, session.status, planTitle(session),
      JSON.stringify(session.goal), JSON.stringify(session.diagnosisChat),
      session.diagnosis ? JSON.stringify(session.diagnosis) : null,
      session.plan ? JSON.stringify(session.plan) : null,
      JSON.stringify(session.notes), JSON.stringify(session.quizzes),
      JSON.stringify(session.reviews), JSON.stringify(session.experiences),
      session.createdAt || new Date().toISOString(), session.updatedAt || new Date().toISOString()
    );
}

export function savePlan(session) {
  open()
    .prepare(
      `UPDATE plans SET status=?, title=?, goal_json=?, chat_json=?, diagnosis_json=?,
        plan_json=?, notes_json=?, quizzes_json=?, reviews_json=?, experiences_json=?, updated_at=?
       WHERE id=? AND user_id=?`
    )
    .run(
      session.status, planTitle(session), JSON.stringify(session.goal),
      JSON.stringify(session.diagnosisChat),
      session.diagnosis ? JSON.stringify(session.diagnosis) : null,
      session.plan ? JSON.stringify(session.plan) : null,
      JSON.stringify(session.notes), JSON.stringify(session.quizzes),
      JSON.stringify(session.reviews), JSON.stringify(session.experiences),
      new Date().toISOString(), session.id, session.userId
    );
  checkpointWal();
}

/* ---------------- WAL checkpoint（拷库安全）----------------
   WAL 模式下新数据先落 -wal 旁文件，只拷贝 .db 主文件会拿到空壳。
   TRUNCATE checkpoint 把 WAL 内容合回主库并清空旁文件：savePlan 后择机执行（10 秒节流，
   避免高频写时反复重写 WAL），进程退出（SIGINT/SIGTERM）时强制执行一次——
   保证任意时刻单独拷贝 .db 都能读到完整数据（打包提交 / 换机演示不翻车）。 */
let lastCheckpointAt = 0;
const CHECKPOINT_INTERVAL_MS = 10 * 1000;

export function checkpointWal(force = false) {
  if (!db) return;
  const nowMs = Date.now();
  if (!force && nowMs - lastCheckpointAt < CHECKPOINT_INTERVAL_MS) return;
  lastCheckpointAt = nowMs;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch (err) {
    console.warn('[store] WAL checkpoint 失败（不影响业务）:', err?.message);
  }
}

function planTitle(session) {
  if (session.plan?.title) return session.plan.title;
  return String(session.goal?.text || '未命名计划').slice(0, 24);
}

export function getPlanRow(userId, planId) {
  return (
    open()
      .prepare('SELECT * FROM plans WHERE id = ? AND user_id = ?')
      .get(planId, userId) || null
  );
}

export function getLatestPlanRow(userId) {
  return (
    open()
      .prepare('SELECT * FROM plans WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(userId) || null
  );
}

export function listPlanRows(userId) {
  return open()
    .prepare('SELECT * FROM plans WHERE user_id = ? ORDER BY updated_at DESC')
    .all(userId);
}

export function deletePlanRow(userId, planId) {
  open().prepare('DELETE FROM plans WHERE id = ? AND user_id = ?').run(planId, userId);
}

export function countPlans(userId) {
  return open().prepare('SELECT COUNT(*) AS n FROM plans WHERE user_id = ?').get(userId).n;
}

/* ---------------- 搜索缓存（知乎开放平台 24h 去重） ---------------- */

export function getFlag(userId, key) {
  const row = open().prepare('SELECT value FROM user_flags WHERE user_id = ? AND key = ?').get(userId, key);
  return row ? row.value : null;
}

// 按 key 反查 flag 归属（OAuth 回调不带 Bearer，用 state 反查用户身份）
export function getFlagByKey(key) {
  return open().prepare('SELECT user_id, value FROM user_flags WHERE key = ?').get(key) || null;
}

export function setFlag(userId, key, value) {
  open()
    .prepare('INSERT OR REPLACE INTO user_flags (user_id, key, value) VALUES (?,?,?)')
    .run(userId, key, String(value));
}

export function getSearchCache(key) {
  return open().prepare('SELECT * FROM search_cache WHERE cache_key = ?').get(key) || null;
}

export function setSearchCache(key, payload) {
  open()
    .prepare('INSERT OR REPLACE INTO search_cache (cache_key, payload, created_at) VALUES (?,?,?)')
    .run(key, payload, Date.now());
}

/* ---------------- 知识指纹（知乎兴趣画像，manual/oauth 双轨同构） ---------------- */

export function getFingerprintRow(userId) {
  return (
    open()
      .prepare('SELECT * FROM user_fingerprint WHERE user_id = ?')
      .get(userId) || null
  );
}

export function saveFingerprint(userId, source, payload) {
  open()
    .prepare('INSERT OR REPLACE INTO user_fingerprint (user_id, source, payload_json, updated_at) VALUES (?,?,?,?)')
    .run(userId, source, JSON.stringify(payload), new Date().toISOString());
}

export function deleteFingerprint(userId) {
  open().prepare('DELETE FROM user_fingerprint WHERE user_id = ?').run(userId);
}

export function setUserOpenId(userId, openId) {
  open().prepare('UPDATE users SET zhihu_open_id = ? WHERE id = ?').run(openId || null, userId);
}

// 知乎身份键（/user 的 hash_id 或无损 uid 字符串）↔ 应用账号绑定
export function setUserIdentity(userId, identity) {
  open().prepare('UPDATE users SET zhihu_identity = ? WHERE id = ?').run(identity || null, userId);
}

export function findUserByIdentity(identity) {
  if (!identity) return null;
  return open().prepare('SELECT * FROM users WHERE zhihu_identity = ?').get(identity) || null;
}

// 兜底：授权流程中断时可能只写入了 uid（open_id），按它找回账号避免重复建号
export function findUserByOpenId(openId) {
  if (!openId) return null;
  return open().prepare('SELECT * FROM users WHERE zhihu_open_id = ?').get(String(openId)) || null;
}

// 绑定了同一 uid 的全部账号。uid 上没有唯一约束：游客账号可能残留同一 uid，登录流要从中挑出正式账号
export function listUsersByOpenId(openId) {
  if (!openId) return [];
  return open().prepare('SELECT * FROM users WHERE zhihu_open_id = ?').all(String(openId));
}

// 游客账号原地升级为正式账号：只改用户名与昵称，user id 不变 → 计划/笔记/测验/经验等数据全部原样保留
export function upgradeGuestToReal(userId, { username, nickname }) {
  open()
    .prepare('UPDATE users SET username = ?, nickname = ? WHERE id = ?')
    .run(username, String(nickname || '').slice(0, 20), userId);
}

/* ---------------- 相册（地图打卡照片，旅程记忆跨计划保留） ---------------- */

export function listAlbumPhotos(userId) {
  return open()
    .prepare('SELECT * FROM album_photos WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId);
}

export function insertAlbumPhoto({ id, userId, planId, title, memo, season, image, createdAt }) {
  open()
    .prepare(
      'INSERT INTO album_photos (id, user_id, plan_id, title, memo, season, image, created_at) VALUES (?,?,?,?,?,?,?,?)'
    )
    .run(id, userId, planId, title || '', memo || '', season || '', image, createdAt);
}

export function deleteAlbumPhoto(userId, id) {
  open().prepare('DELETE FROM album_photos WHERE id = ? AND user_id = ?').run(id, userId);
}

/* ---------------- 旧版 JSON 数据一次性迁移 ---------------- */

function migrateLegacyJson() {
  try {
    const authFile = path.join(DATA_DIR, 'auth.json');
    const sessionsDir = path.join(DATA_DIR, 'sessions');
    const legacyFile = path.join(DATA_DIR, 'session.json');
    const hasAuth = fs.existsSync(authFile);
    const hasSessions = fs.existsSync(sessionsDir);
    const hasLegacy = fs.existsSync(legacyFile);
    const existingUsers = open().prepare('SELECT COUNT(*) AS n FROM users').get().n;
    if (!hasAuth && !hasSessions && !hasLegacy) return;
    if (existingUsers > 0) return; // 已迁移过

    console.log('[migrate] 检测到旧版 JSON 数据，开始迁移到 SQLite …');
    if (hasAuth) {
      const db = JSON.parse(fs.readFileSync(authFile, 'utf8'));
      for (const u of db.users || []) {
        if (findUserById(u.id) || findUserByUsername(u.username)) continue;
        insertUser({ id: u.id, username: u.username, nickname: u.nickname || '', salt: u.salt, hash: u.hash, createdAt: u.createdAt || new Date().toISOString() });
      }
      for (const [token, info] of Object.entries(db.tokens || {})) {
        if (info?.expiresAt > Date.now()) saveToken(token, info.userId, info.expiresAt);
      }
    }

    const importSession = (session, userId) => {
      const planId = `p${userId}${String(session.createdAt || Date.now()).slice(11, 22).replace(/[-:.TZ]/g, '')}`;
      const row = {
        id: planId,
        userId,
        status: session.status || 'diagnosing',
        title: session.plan?.title || String(session.goal?.text || '未命名计划').slice(0, 24),
        goal_json: JSON.stringify(session.goal || {}),
        chat_json: JSON.stringify(session.diagnosisChat || []),
        diagnosis_json: session.diagnosis ? JSON.stringify(session.diagnosis) : null,
        plan_json: session.plan ? JSON.stringify(session.plan) : null,
        notes_json: JSON.stringify(session.notes || {}),
        quizzes_json: JSON.stringify(session.quizzes || []),
        reviews_json: JSON.stringify(session.reviews || []),
        experiences_json: JSON.stringify(session.experiences || []),
        created_at: session.createdAt || new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      createPlan({ ...session, ...row });
      return planId;
    };

    if (hasSessions) {
      for (const f of fs.readdirSync(sessionsDir)) {
        if (!f.endsWith('.json')) continue;
        try {
          const session = JSON.parse(fs.readFileSync(path.join(sessionsDir, f), 'utf8'));
          const userId = f.replace('.json', '');
          if (!findUserById(userId)) {
            console.warn(`[migrate] 跳过 ${f}：用户 ${userId} 不存在`);
            continue;
          }
          importSession(session, userId);
          console.log(`[migrate] 已导入 ${f} → ${planTitle(session)}`);
        } catch (err) {
          console.warn(`[migrate] 导入 ${f} 失败:`, err?.message);
        }
      }
    }
    if (hasLegacy) {
      // 旧版匿名会话归属第一个用户
      try {
        const session = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
        const first = open().prepare('SELECT id FROM users ORDER BY created_at LIMIT 1').get();
        if (first) importSession(session, first.id);
      } catch {
        /* 忽略 */
      }
    }

    // 迁移完成后重命名原文件留档
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    if (hasAuth) fs.renameSync(authFile, `${authFile}.migrated-${stamp}`);
    if (hasSessions) fs.renameSync(sessionsDir, `${sessionsDir}.migrated-${stamp}`);
    if (hasLegacy) fs.renameSync(legacyFile, `${legacyFile}.migrated-${stamp}`);
    console.log('[migrate] 迁移完成，原文件已加 .migrated 后缀留档');
  } catch (err) {
    console.warn('[migrate] 迁移失败（不影响新数据写入）：', err?.message);
  }
}
