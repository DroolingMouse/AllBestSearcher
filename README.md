# 看山知山 · AI 学习路径规划与学习辅助工具

  

   2026 知乎黑客松 S3 参赛作品 · 赛道：AI × 知识与探索

 

   「看山知山」帮助说不清学习方向的人先把方向聊清楚，再通过 AI 微诊断摸清现状，排出可执行的学习路径，并以「规划 — 学习 — 测验 — 复盘 — 调整」完整闭环跑通全程。深度结合知乎开放能力：知乎 OAuth 登录与知识指纹、知乎搜索检索真实学习资源、以答代考用知乎真题考试、知乎直答做边缘判分第二裁判。

  

   刘看山全程出镜陪伴 ·  深色/浅色双主题 ·  移动端适配 ·  诊断/规划/调整流式输出

  

---

  

  ## 它解决什么问题

  

  大多数学习类工具假设你上来就能说清「我要学什么」。实际上更多人卡在第一步：

  

  - **说不清方向** →「我想学东西，但不知道学什么」——方向澄清层（Clarify）结合你的知乎收藏/关注/兴趣画像，对话式逐轮收敛候选方向，聊出可确认的学习目标；

  - **说不清水平** → AI 微诊断用自然聊天（不出题）判断现状；

  - **方向太模糊就开课** → 目标清晰度门控（GCS）：规则短路 + LLM 五维评估 + D1 硬门，模糊目标一律先澄清，不允许带病开课；

  - **怕学不完** → 按每周可投入学时分三档生成路径（<8h / 8~20h / ≥20h），小预算自动收敛为少而精的短路径。

  

  新账户注册即自动注入一条**完整示例计划**（含诊断、测验、复盘、地图、相册全部数据），上线即可看到完整效果，不用面对空页面。

  

  ## 快速开始

  

 

  # 1. 安装依赖（Node.js ≥ 22.5，使用内置 node:sqlite，零原生编译依赖）

  ```bash
npm install
```
  

  # 2. 配置密钥：在根目录下新建.env文件，并复制、修改以下的内容到 .env，填入 API Key
  ```plaintext
# 密钥与环境变量（切勿提交到仓库）
DEEPSEEK_API_KEY=sk-xxxxxxxxxxxxxxxx
# 可选：模型名，默认 deepseek-chat
DEEPSEEK_MODEL=deepseek-chat
# 可选：API 地址，默认 https://api.deepseek.com
DEEPSEEK_BASE_URL=https://api.deepseek.com
# 服务端口，默认 3000
PORT=5065

# 知乎开放平台 Access Secret（服务端持有，勿提交仓库/勿暴露到前端）
ZHIHU_ACCESS_SECRET=
# 可选：知乎直答作为以答代考第二裁判时的模型档位，默认 zhida-thinking-1p5（可选 zhida-fast-1p5）
# ZHIDA_MODEL=zhida-thinking-1p5
# 可选：设为 0 关闭第二裁判（主评审处于通过线边缘时不再调用知乎直答）
# ZHIDA_SECOND_JUDGE=1

# 知乎 OAuth（官方 v0.8.0 协议；App ID/Key 从赛事页面获取，三项填齐后自动启用；步骤见 docs/OAuth接入清单.md）
# 注意：Access Secret 查的是自己账号，查授权用户数据必须同时带 X-OAuth-Token，是两套凭证
# ZHIHU_OAUTH_REDIRECT_URI 必须与赛事页面/开放平台登记值逐字符一致；本地 localhost 不能作为可调通的真实回调
ZHIHU_OAUTH_APP_ID=
ZHIHU_OAUTH_APP_KEY=
ZHIHU_OAUTH_REDIRECT_URI=

# ---------- 目标清晰度门控与 Clarify 层 ----------
# 门控总开关（off 时全部目标直接进诊断，回滚用）
CLARITY_GATE=on
# 澄清对话轮数上限（防刷爆 API，正常用户 8 轮内明确）
CLARIFY_MAX_ROUNDS=8
# 每用户每日澄清 LLM 调用预算（次）
CLARIFY_DAILY_BUDGET=24
# 候选方向晋升为「潜在学习目标」的相关性阈值（0-100）
CLARIFY_RELEVANCE_T=60
# 诊断前问多少的规划准备度阈值（0-100）
READINESS_T=55
# M1 评估超时（毫秒），失败自动降级为保守分档
CLARITY_M1_TIMEOUT_MS=8000
# SSE 看门狗：首帧超时 / 无新内容超时（毫秒），超时发 error 解锁输入框
WATCHDOG_FIRST_MS=25000
WATCHDOG_IDLE_MS=15000

# ---------- 接口限流与防刷（公网部署必开） ----------
# 总开关（off 时全部放行，仅限内网调试）
RATE_LIMIT=on
# 每用户每分钟 AI 调用上限（防突发刷爆）
AI_PER_MIN=30
# 每用户每日 AI 调用预算（次，覆盖全部大模型接口；Clarify 另有 24 次/日独立预算）
AI_DAILY_BUDGET=300
# 同 IP 每小时注册上限（防灌号；默认 50，评委常共享出口 IP）
REGISTER_PER_HOUR=50
# 登录失败锁定阈值与时长（分钟）：同 IP+账号连续失败 N 次后临时锁定
LOGIN_MAX_FAILS=8
LOGIN_LOCK_MINUTES=15
```


  > 密钥只从环境变量读取，不要写进代码或仓库

  

  # 3. 启动

  npm start            # 打开 http://localhost:5065
