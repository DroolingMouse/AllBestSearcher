// 生产库改造脚本：在副本上执行（原文件不动），输出 zhidao.migrated.db
// 改造内容：
//   1. schema 升级：补 search_cache 表（旧版本库缺失时）
//   2. 清除自动化测试残留账号（smoke_* / sw_*）及其计划、令牌
//   3. 清空 search_cache（旧检索词缓存含修复前的污染结果，TTL 反正会过期，直接给生产一个干净起点）
//   4. 清理过期登录令牌
//   5. VACUUM 整理 + 完整性校验
// 用法：node scripts/migrate-production-db.mjs <源db路径> <输出db路径>
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
  console.error('用法: node scripts/migrate-production-db.mjs <源db> <输出db>');
  process.exit(1);
}
fs.copyFileSync(src, dest);
const db = new DatabaseSync(dest);
db.exec('PRAGMA journal_mode = WAL;');

// 1. schema 升级
db.exec(`
  CREATE TABLE IF NOT EXISTS search_cache (
    cache_key TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

// 2. 删除自动化测试残留账号（smoke_* / sw_* 开头）
const junk = db
  .prepare("SELECT id, username FROM users WHERE username LIKE 'smoke\\_%' ESCAPE '\\' OR username LIKE 'sw\\_%' ESCAPE '\\'")
  .all();
for (const u of junk) {
  db.prepare('DELETE FROM plans WHERE user_id = ?').run(u.id);
  db.prepare('DELETE FROM tokens WHERE user_id = ?').run(u.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
}
console.log(`已删除自动化测试账号 ${junk.length} 个：${junk.map((u) => u.username).join(', ') || '无'}`);

// 3. 清空检索缓存（给生产一个修复后检索词的干净起点）
db.prepare('DELETE FROM search_cache').run();
console.log('search_cache 已清空（新检索将由修复后的带工具词查询重建）');

// 4. 清理过期令牌
db.prepare('DELETE FROM tokens WHERE expires_at < ?').run(Date.now());
console.log('过期令牌已清理，剩余有效令牌:', db.prepare('SELECT COUNT(*) AS n FROM tokens').get().n);

// 5. 校验与统计
const check = db.prepare('PRAGMA integrity_check').get();
console.log('完整性校验:', check.integrity_check);
const remain = db.prepare('SELECT username FROM users ORDER BY created_at').all();
console.log('保留账号:', remain.map((u) => u.username).join(', '));
console.log('剩余计划数:', db.prepare('SELECT COUNT(*) AS n FROM plans').get().n);
db.exec('VACUUM');
db.close();
console.log(`\n✅ 改造完成: ${dest}`);
