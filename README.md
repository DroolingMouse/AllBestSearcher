# 看山知山 | Satori

把想学的方向变成可执行的学习路径，用知乎真题检验成果，再把阶段进度走成一段看得见的旅程。

知乎黑客松 S3 · 湾区共创季 · **AI × 知识与探索**

[在线体验](https://www.allbestsearcher.top) · [参赛项目](https://www.zhihu.com/hackathon/project/30198?activity_code=zhihu_hackathon_2026_p3) · [产品说明计划书](docs/产品说明计划书.md)

## 能做什么

- **找方向、建计划。** 从兴趣对话、知乎热榜或明确目标出发，经四步向导与微诊断生成阶段路径。
- **按阶段学习。** 在笔记、知识点与知乎来源之间切换，可用 AI 整理、补漏，支持 Markdown 及 PDF 导入和打印导出。
- **以答代考。** 选择真实知乎问题，写一篇回答草稿。预审给出改进建议与社区对照。用户可以复盘或打开原题页自主发布。也支持出题和聊天测验。
- **复盘与调整。** 将正面和错误经验留到后续学习，可手动编辑计划或在答疑坊确认调整建议。
- **学习旅程。** 完成阶段任务让四季沙盘逐步生长，可拍照、回看学习护照，毕业后生成带来源的旅行攻略。

想先看流程，可以在登录页点「免注册体验示例计划」。游客有独立 AI 额度，计划会定期清理。

## 本地启动

需要 Node.js **22.5 或更高版本**与 npm。服务端使用内置 `node:sqlite`。推荐从本版源码根目录运行以下命令。

```powershell
npm ci --omit=optional
Copy-Item .env.example .env
npm start
```

macOS 或 Linux 用 `cp .env.example .env` 复制模板。较早的仓库版本可能把模板命名为 `example.env`。默认打开 [localhost:5065](http://localhost:5065)。本地可以先用游客入口验收示例和笔记编辑；生成、预审及知乎在线能力需要相应凭据。

| 配置项 | 用途 |
|---|---|
| `DEEPSEEK_API_KEY` | 启用微诊断、生成计划、AI 测验、复盘等调用 |
| `DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL` | 可选，覆盖模型地址和名称 |
| `ZHIHU_ACCESS_SECRET` | 启用知乎检索、真题、社区摘要、热榜与直答 |
| `ZHIHU_OAUTH_APP_ID`、`ZHIHU_OAUTH_APP_KEY`、`ZHIHU_OAUTH_REDIRECT_URI` | 启用知乎登录及兴趣授权。完整回调须与平台登记一致，并指向本应用 `/auth/callback` |
| `PORT`、`ZHIDAO_DATA_DIR` | 调整服务端口或指定持久化目录。默认端口是 `5065`，数据库默认位于 `data/` |

配置项与默认值见 [.env.example](.env.example)。`.env`、本机数据库和包含真实用户草稿的验证数据请保留在本机。

## 项目结构

```text
public/               原生 JavaScript 界面和静态资源
  css/                原组件样式与全站旅程主题
  js/views/           路由页面
server/               Express、SQLite、AI 管线和知乎开放平台接入
scripts/              离线校准、审计与冒烟验证
docs/                 产品计划书、技术说明、版本修订与评分方法
```

前端使用原生 ES Modules、ECharts、Toast UI Editor 和 three.js。服务端以 Express 提供 JSON 与 SSE 接口，并用 SQLite 按账号保存计划、笔记、测验、复盘和相册。外部资料保留来源，按现有缓存、额度和降级处理。

## 开发与验证

- `npm run dev` 启用 Node 监听重启。
- `node scripts/audit-imports.cjs` 检查服务端模块的导入引用。
- `node scripts/smoke-test.mjs` 对本地服务运行完整链路冒烟。它会创建测试账号、写入测试数据，并消耗已配置的模型和接口额度。建议使用专用测试数据库。

以答代考 v2 用四维量规与草稿证据计算学习得分，单独提供发布建议和社区反馈。60 分线附近由知乎直答条件复核，掌握度按知识点证据回写。合成样本复测及适用边界见 [评分管线设计 v2](docs/以答代考评分管线设计v2.md)。

## 文档

- [全站界面改版说明](docs/全站界面改版说明.md) · [计划书修订说明](docs/产品说明计划书-修订稿.md)
- [技术说明](docs/技术说明.md)
- [以答代考评分管线设计 v2 与复测](docs/以答代考评分管线设计v2.md) · [旧版评分信度校准摘要](docs/以答代考信度校准-结论摘要.md)

## 授权与素材

公开仓库的代码许可见 [Apache-2.0 许可证](https://github.com/DroolingMouse/Satori/blob/main/LICENSE)。刘看山、知乎标识及第三方素材按各自授权使用。
