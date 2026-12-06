// 账号体系：scrypt 加盐密码哈希 + 随机 Bearer Token（SQLite 持久化，7 天有效）
import crypto from 'node:crypto';
import {
  findUserByUsername as storeFindUserByUsername,
  findUserById as storeFindUserById,
  findUserByIdentity as storeFindUserByIdentity,
  findUserByOpenId as storeFindUserByOpenId,
  setUserIdentity as storeSetUserIdentity,
  upgradeGuestToReal as storeUpgradeGuestToReal,
  insertUser,
  saveToken,
  removeToken,
  getTokenRecord,
  pruneExpiredTokens
} from './store.js';
export class AuthError extends Error {}

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, salt, expectedHex) {
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function findUserByUsername(username) {
  return storeFindUserByUsername(username);
}

export function findUserById(id) {
  return storeFindUserById(id);
}

// 知乎身份键（hash_id/uid）↔ 应用账号
export function findUserByIdentity(identity) {
  return storeFindUserByIdentity(identity);
}

export function findUserByOpenId(openId) {
  return storeFindUserByOpenId(openId);
}

export function bindZhihuIdentity(userId, identity) {
  storeSetUserIdentity(userId, identity);
}

// 游客账号原地升级为正式账号：换用户名（guest_ → zh_ 前缀）与昵称；user id 不变，数据全保留
export function upgradeGuestToReal(userId, { username, nickname }) {
  storeUpgradeGuestToReal(userId, { username, nickname });
}

export function createUser({ username, password, nickname = '' }) {
  const { salt, hash } = hashPassword(password);
  const user = {
    id: `u${Date.now()}${crypto.randomBytes(3).toString('hex')}`,
    username: String(username).trim(),
    nickname: String(nickname || '').trim().slice(0, 20),
    salt,
    hash,
    createdAt: new Date().toISOString()
  };
  insertUser(user);
  return user;
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname || '',
    createdAt: row.created_at,
    avatarUrl: row.avatar_url || '',
    // 免登录体验标记：前端据此显示体验横幅/体验额度（guest_ 前缀由 /auth/guest 统一生成）
    guest: String(row.username || '').startsWith('guest_')
  };
}

export function issueToken(userId) {
  pruneExpiredTokens();
  const token = crypto.randomBytes(24).toString('hex');
  saveToken(token, userId, Date.now() + TOKEN_TTL_MS);
  return token;
}

export function revokeToken(token) {
  removeToken(token);
}

export function resolveToken(token) {
  if (!token) return null;
  const info = getTokenRecord(token);
  if (!info || info.expires_at < Date.now()) return null;
  return findUserById(info.user_id);
}

export function extractToken(req) {
  const header = req.headers.authorization || '';
  return header.replace(/^Bearer\s+/i, '').trim();
}
