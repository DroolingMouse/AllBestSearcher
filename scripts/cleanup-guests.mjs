// 清理免登录体验产生的游客账号（用户名 guest_ 前缀）。
//
// 用法：
//   node scripts/cleanup-guests.mjs            # 只看会删多少（dry-run，默认 7 天前）
//   node scripts/cleanup-guests.mjs --apply    # 真正删除
//   node scripts/cleanup-guests.mjs --apply 0  # 删掉全部游客（演示前一天重置用）
//
// 说明：
// - 只动 guest_ 前缀的账号，正式账号与其数据完全不受影响；
// - 关联表按 user_id 一并清理，避免留下孤儿行；
// - 数据目录与运行服务一致（默认 <项目>/data，可用 ZHIDAO_DATA_DIR 覆盖）。
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.ZHIDAO_DATA_DIR ? path.resolve(process.env.ZHIDAO_DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'zhidao.db');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const daysArg = args.find((a) => /^\d+$/.test(a));
const days = daysArg === undefined ? 7 : Number(daysArg);
const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

if (!fs.existsSync(DB_FILE)) {
  console.error(`找不到数据库：${DB_FILE}`);
  process.exit(1);
}

const db = new DatabaseSync(DB_FILE);
const PREFIX = "username LIKE 'guest\\_%' ESCAPE '\\'";

const candidates = db
  .prepare(`SELECT id, username, created_at FROM users WHERE ${PREFIX} AND created_at < ? ORDER BY created_at`)
  .all(cutoff);

console.log(`数据库：${DB_FILE}`);
console.log(`条件：guest_ 前缀且 created_at < ${cutoff}（${days} 天前）`);
console.log(`命中：${candidates.length} 个游客账号`);
for (const u of candidates.slice(0, 10)) console.log(`  - ${u.username}  ${u.created_at}`);
if (candidates.length > 10) console.log(`  … 其余 ${candidates.length - 10} 个`);

if (!candidates.length) {
  console.log('没有需要清理的游客账号。');
  db.close();
  process.exit(0);
}

if (!apply) {
  console.log('\n这是 dry-run。确认无误后加 --apply 真正删除。');
  db.close();
  process.exit(0);
}

const ids = candidates.map((u) => u.id);
const placeholders = ids.map(() => '?').join(',');
const tables = ['tokens', 'plans', 'user_flags', 'album_photos', 'user_fingerprint', 'users'];
const counts = {};
db.exec('BEGIN');
try {
  for (const t of tables) {
    const column = t === 'users' ? 'id' : 'user_id';
    const res = db.prepare(`DELETE FROM ${t} WHERE ${column} IN (${placeholders})`).run(...ids);
    counts[t] = Number(res.changes) || 0;
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error('清理失败，已回滚：', err.message);
  db.close();
  process.exit(1);
}

console.log('\n已删除：');
for (const [t, n] of Object.entries(counts)) console.log(`  ${t}: ${n} 行`);
db.close();
