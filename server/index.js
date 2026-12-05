import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import router from './routes.js';
import { APP_NAME } from './prompts.js';
import { checkpointWal } from './store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = express();
// 信任反向代理：部署在 nginx 等之后时 req.ip 取真实客户端 IP（IP 级限流/登录锁定依赖此值）
app.set('trust proxy', 1);

// 前端源码强禁缓存（no-store）：迭代部署后所有用户浏览器即时拿到最新版本，
// 杜绝「线上 Bug = 用户缓存旧模块」一类问题；js/css 体积小，全量拉取代价可忽略
app.use((req, res, next) => {
  if (req.path.startsWith('/js/') || req.path.startsWith('/css/') || req.path === '/' || req.path === '/index.html') {
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
  // 本地化第三方库（echarts/three 等约 1MB 级）：协商缓存（ETag 304），内容变更即失效
  else if (req.path.startsWith('/vendor/')) {
    res.set('Cache-Control', 'no-cache');
  }
  next();
});

app.use(express.json({ limit: '2mb' }));

// 前端依赖以本地静态文件提供（离线可用）
app.get('/vendor/echarts.min.js', (req, res) => res.sendFile(resolveDep('echarts/dist/echarts.min.js')));
app.get('/vendor/marked.min.js', (req, res) => res.sendFile(resolveDep('marked/marked.min.js')));
// Markdown 富文本编辑器与 XSS 净化
// Toast UI Editor 使用官方 all-in-one 打包（内联 prosemirror），本地化存放于 public/vendor
app.get('/vendor/tui-editor.js', (req, res) => res.sendFile(path.join(ROOT, 'public', 'vendor', 'toastui-editor-all.min.js')));
app.get('/vendor/tui-editor.css', (req, res) => res.sendFile(resolveDep('@toast-ui/editor/dist/toastui-editor.css')));
app.get('/vendor/tui-editor-dark.css', (req, res) => res.sendFile(resolveDep('@toast-ui/editor/dist/theme/toastui-editor-dark.css')));
app.get('/vendor/purify.min.js', (req, res) => res.sendFile(resolveDep('dompurify/dist/purify.min.js')));
// 学习地图：three.js（UMD 全局构建，本地化离线可用）
app.get('/vendor/three.min.js', (req, res) => res.sendFile(path.join(ROOT, 'public', 'vendor', 'three.min.js')));
// PDF 导入：pdf.js legacy UMD（含 worker，本地化）
app.get('/vendor/pdf.min.js', (req, res) => res.sendFile(resolveDep('pdfjs-dist/legacy/build/pdf.min.js')));
app.get('/vendor/pdf.worker.min.js', (req, res) => res.sendFile(resolveDep('pdfjs-dist/legacy/build/pdf.worker.min.js')));

app.use('/api', router);

// 知乎 OAuth 回调别名（应用层挂载）：官方约定路径 /auth/callback → API 规范路径，
// query（state / authorization_code）原样透传。router 挂在 /api 下，裸路径 /auth/callback
// 若不在此桥接会落进 SPA 兜底，导致真实授权码无人处理（2026-12-05 实测踩坑）
app.get('/auth/callback', (req, res) => {
  const qi = (req.originalUrl || req.url || '').indexOf('?');
  res.redirect(302, '/api/zhihu/oauth/callback' + (qi >= 0 ? (req.originalUrl || req.url).slice(qi) : ''));
});

app.use(express.static(path.join(ROOT, 'public')));

// SPA 兜底
app.get(/^\/(?!api|vendor).*/, (req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

function resolveDep(rel) {
  return path.join(ROOT, 'node_modules', rel);
}

const PORT = Number(process.env.PORT) || 5065;
app.listen(PORT, () => {
  const hasKey = Boolean(process.env.DEEPSEEK_API_KEY);
  console.log(`「${APP_NAME}」Demo 已启动: http://localhost:${PORT}（吉祥物：刘看山 © 知乎 · Demo 非商用）`);
  if (!hasKey) console.warn('警告: 未配置 DEEPSEEK_API_KEY，请复制 .env.example 为 .env 并填入密钥');
});

// 退出时强制 WAL checkpoint（P0-4）：把 -wal 旁文件合回主库再清空，
// 保证打包提交 / 换机演示时单独拷贝 .db 也能读到完整数据
function shutdown(signal) {
  console.log(`收到 ${signal}，执行 WAL checkpoint 后退出…`);
  try {
    checkpointWal(true);
  } catch {
    /* 忽略：退出路径不再抛错 */
  }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
