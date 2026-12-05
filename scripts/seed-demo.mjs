// 生成演示账号与丰富的示例学习数据（SQLite 版）
// 用法：node scripts/seed-demo.mjs   （覆盖 demo 账号的密码与示例计划数据）
// 账号：demo / demo123456
import crypto from 'node:crypto';
import { findUserByUsername, insertUser, createPlan, listPlanRows } from '../server/store.js';
import { hashPassword } from '../server/auth.js';

const USERNAME = 'demo';
const PASSWORD = 'demo123456';

const daysAgo = (n, h = 20) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(h, Math.floor(Math.random() * 50) + 5, 0, 0);
  return d.toISOString();
};

let user = findUserByUsername(USERNAME);
if (!user) {
  const { salt, hash } = hashPassword(PASSWORD);
  insertUser({
    id: `useed${crypto.randomBytes(3).toString('hex')}`,
    username: USERNAME,
    nickname: '演示用户',
    salt,
    hash,
    createdAt: daysAgo(30, 9)
  });
  user = findUserByUsername(USERNAME);
}

const userId = user.id;

const topics = (defs, masteries) =>
  defs.map((name, i) => ({ id: '', name, hours: 2 + (i % 3), why: '', mastery: masteries[i] ?? 0 }));

const plan = {
  title: '四周Python销售分析',
  summary: '从零代码到独立完成销售数据的清洗、统计与可视化',
  advice:
    '你已有Excel函数和统计基础，学习时多把pandas操作类比成Excel函数（如VLOOKUP→merge、SUM→sum），能降低理解门槛。每天2小时务必动手敲代码，不要只看视频；遇到报错先读错误信息再搜索，这是编程入门的关键习惯。',
  createdAt: daysAgo(30, 9),
  stages: [
    {
      id: 's1', name: 'Python语法与数据思维', goal: '建立编程信心，能用Python处理简单数据并理解数据分析流程',
      weeks: 1, milestone: '独立写出一个读取CSV并计算列均值的脚本，能解释每行代码作用',
      resources: ['B站基础Python系统课', '官方文档（Python教程）', '交互式编程练习平台'],
      topics: topics(
        ['变量与数据类型', '列表与字典', '条件与循环', '函数定义与调用', '文件读写与异常处理'],
        [78, 72, 64, 46, 38]
      ).map((t, i) => ({ ...t, id: `s1t${i + 1}`, mastery: [78, 72, 64, 46, 38][i] })),
      status: 'reviewed', start: daysAgo(28, 0).slice(0, 10), end: daysAgo(22, 0).slice(0, 10)
    },
    {
      id: 's2', name: 'pandas数据清洗', goal: '掌握 DataFrame 的读取、清洗与转换，能处理缺失值与重复值',
      weeks: 1, milestone: '对一份含缺失值、重复值的销售数据完成清洗，输出干净数据集',
      resources: ['pandas官方10分钟入门', 'Kaggle清洗实战数据集'],
      topics: topics(
        ['Series与DataFrame', '数据读取与保存', '缺失值与重复值处理', '数据类型转换与字符串处理', '数据筛选与排序'],
        [55, 48, 40, 22, 18]
      ).map((t, i) => ({ ...t, id: `s2t${i + 1}`, mastery: [55, 48, 40, 22, 18][i] })),
      status: 'learning', start: daysAgo(21, 0).slice(0, 10), end: daysAgo(15, 0).slice(0, 10)
    },
    {
      id: 's3', name: '分组统计与业务分析', goal: '能按维度做销售分组统计，输出业务指标',
      weeks: 1, milestone: '完成一份按区域、产品、月份的多维销售统计报告',
      resources: ['pandas groupby 文档', '业务分析案例集'],
      topics: topics(
        ['groupby分组聚合', '透视表pivot_table', '多表合并merge', '时间序列处理', '描述性统计与业务指标'],
        [12, 8, 5, 0, 0]
      ).map((t, i) => ({ ...t, id: `s3t${i + 1}`, mastery: [12, 8, 5, 0, 0][i] })),
      status: 'pending', start: daysAgo(14, 0).slice(0, 10), end: daysAgo(8, 0).slice(0, 10)
    },
    {
      id: 's4', name: '数据可视化与综合实战', goal: '用 matplotlib 绘制规范图表，完成综合分析项目',
      weeks: 1, milestone: '产出一份含清洗、统计、5张以上图表的销售分析报告（Jupyter Notebook）',
      resources: ['matplotlib官方图库', '综合实战项目模板'],
      topics: topics(
        ['matplotlib基础绘图', 'seaborn统计图表', '图表设计与美化', 'Jupyter Notebook使用', '综合项目实战'],
        [0, 0, 0, 0, 0]
      ).map((t, i) => ({ ...t, id: `s4t${i + 1}`, mastery: [0, 0, 0, 0, 0][i] })),
      status: 'pending', start: daysAgo(7, 0).slice(0, 10), end: daysAgo(1, 0).slice(0, 10)
    }
  ],
  lastAdjust: { at: daysAgo(6, 21), summary: '阶段一测验显示循环与函数偏弱，已为其增加学时并安排巩固练习。' },
  adjustCount: 1
};

const notes = {
  s1: {
    raw: `# 阶段一学习笔记

## 变量与数据类型
- 变量是**指向对象的名称**，不是"盒子"
- \`type()\` 可以查看类型，\`int / float / str / bool\`

\`\`\`python
x = 10          # int
price = 9.9     # float
name = "销售表"  # str
print(type(x))  # <class 'int'>
\`\`\`

## 循环踩过的坑
1. \`range(3)\` 是 0,1,2 **不包含 3**
2. \`continue\` 跳过本次，\`break\` 才是跳出循环

> 教训：循环变量名不要用 l（和 1 太像了）

| 函数 | 作用 | 例子 |
| --- | --- | --- |
| len() | 长度 | len([1,2]) → 2 |
| append() | 尾部添加 | lst.append(3) |
| sum() | 求和 | sum([1,2,3]) → 6 |
`,
    organized: `## 变量与数据类型（整理版）
- **变量**：指向内存中对象的名称；赋值即绑定
- ⚠️ "盒子比喻"容易误导：Python 变量是引用

\`\`\`python
x = 10
y = x        # y 指向同一个对象
x = 20       # x 改绑，y 仍是 10
print(y)     # 10
\`\`\`

## 与路径知识点关联
覆盖：变量与数据类型、条件与循环（部分）
缺口：函数参数传递、文件读写
`,
    gaps: {
      summary: '基础概念已建立，循环与函数仍有理解缺口',
      at: daysAgo(20, 21),
      gaps: [
        { topic: '条件与循环', desc: '对 for-else 与 continue/break 混用理解不清', severity: '高', suggestion: '手写 5 个循环小例子逐行验证' },
        { topic: '函数定义与调用', desc: '参数默认值与返回值概念混淆', severity: '中', suggestion: '写一个带默认参数的统计函数' }
      ]
    },
    updatedAt: daysAgo(20, 22)
  },
  s2: {
    raw: `# pandas 第二周笔记

## Series 与 DataFrame
- DataFrame = 带索引的表格，\`df.head()\` 看前 5 行

\`\`\`python
import pandas as pd
df = pd.read_csv('sales.csv')
df.info()        # 列类型与缺失情况
df.describe()    # 数值列统计
\`\`\`

## 清洗三板斧
- 缺失值：\`df.dropna()\` / \`df.fillna(0)\`
- 重复值：\`df.duplicated()\` 先看再 \`df.drop_duplicates()\`
- 类型：\`df['date'] = pd.to_datetime(df['date'])\`

**疑问**：fillna 用均值还是中位数？什么场景用哪个？
`,
    organized: '',
    gaps: null,
    updatedAt: daysAgo(3, 21)
  }
};

const quizzes = [
  {
    id: 'quizSeed1', stageId: 's1', mode: 'questions', status: 'graded', startedAt: daysAgo(22, 20),
    questions: null, chat: [],
    result: {
      gradedAt: daysAgo(22, 20),
      overall: { score: 46, summary: '基础概念有印象但动手能力弱，循环控制与函数是主要失分点。' },
      topicScores: [
        { topic: '变量与数据类型', score: 70, comment: '概念清晰' },
        { topic: '列表与字典', score: 55, comment: '索引越界' },
        { topic: '条件与循环', score: 35, comment: 'continue 逻辑理解错误' },
        { topic: '函数定义与调用', score: 30, comment: '返回值概念不清' },
        { topic: '文件读写与异常处理', score: 40, comment: 'with 语法不熟' }
      ],
      wrongPoints: [
        { topic: '条件与循环', mistake: '以为 continue 会跳出整个循环', lesson: 'continue 只跳过本次迭代' },
        { topic: '列表与字典', mistake: '用 lst[5] 取最后一个元素导致越界', lesson: '最后一个元素是 lst[-1]' }
      ],
      unmatched: []
    }
  },
  {
    id: 'quizSeed2', stageId: 's1', mode: 'chat', status: 'graded', startedAt: daysAgo(16, 20),
    questions: null,
    chat: [
      { role: 'assistant', content: '说说 range(3) 会生成什么？', ts: daysAgo(16, 20) },
      { role: 'user', content: '生成 0 1 2，不包含 3，因为终点是开区间', ts: daysAgo(16, 20) },
      { role: 'assistant', content: '很好！那 append 之后列表长度怎么变？', ts: daysAgo(16, 20) },
      { role: 'user', content: '加 1，append 返回 None，要原地修改列表', ts: daysAgo(16, 20) }
    ],
    result: {
      gradedAt: daysAgo(16, 21),
      overall: { score: 68, summary: '比上次明显进步，循环与列表理解到位，函数仍需巩固。' },
      topicScores: [
        { topic: '变量与数据类型', score: 80, comment: '扎实' },
        { topic: '列表与字典', score: 75, comment: '掌握 append 语义' },
        { topic: '条件与循环', score: 70, comment: '已纠正 continue 误区' },
        { topic: '函数定义与调用', score: 45, comment: '能写出但参数传递说不清' },
        { topic: '文件读写与异常处理', score: 42, comment: '异常捕获顺序模糊' }
      ],
      wrongPoints: [{ topic: '函数定义与调用', mistake: '以为修改参数会影响外部变量', lesson: '不可变对象的传参是值拷贝' }],
      unmatched: []
    }
  },
  {
    id: 'quizSeed3', stageId: 's2', mode: 'questions', status: 'graded', startedAt: daysAgo(3, 20),
    questions: null, chat: [],
    result: {
      gradedAt: daysAgo(3, 21),
      overall: { score: 52, summary: 'pandas 核心对象理解到位，清洗操作链还不熟练。' },
      topicScores: [
        { topic: 'Series与DataFrame', score: 68, comment: '结构理解正确' },
        { topic: '数据读取与保存', score: 60, comment: 'read_csv 参数记得不全' },
        { topic: '缺失值与重复值处理', score: 52, comment: 'fillna 策略选择模糊' },
        { topic: '数据类型转换与字符串处理', score: 30, comment: 'str 访问器不熟' },
        { topic: '数据筛选与排序', score: 28, comment: 'loc/iloc 区分不清' }
      ],
      wrongPoints: [{ topic: '数据筛选与排序', mistake: '混用 loc 与 iloc 导致取错行', lesson: 'loc 按标签、iloc 按位置' }],
      unmatched: []
    }
  }
];

const reviews = [
  {
    id: 'revSeed1', stageId: 's1', stageName: 'Python语法与数据思维', at: daysAgo(21, 21),
    summary: '阶段一完成度不错：从零基础到能独立写脚本，循环与列表进步明显，函数与异常处理需在阶段二继续渗透。',
    errorLessons: [
      { title: 'continue 与 break 语义混淆', detail: 'continue 跳过本次、break 跳出循环；写循环前先画执行流程。' },
      { title: '列表索引越界', detail: '取末尾用 lst[-1]；操作前先 len() 确认长度。' }
    ],
    positiveLessons: [
      { title: '先看官方文档再动手', detail: '比直接搜索视频效率更高，继续保持。' }
    ],
    nextSuggestion: '阶段二学习中继续每天 15 分钟小练习巩固函数。'
  },
  {
    id: 'revSeed2', stageId: 's2', stageName: 'pandas数据清洗', at: daysAgo(2, 21),
    summary: 'pandas 入门顺利，DataFrame 思维初步建立，但 loc/iloc 与清洗链仍需要通过真实数据反复练。',
    errorLessons: [{ title: 'loc 与 iloc 混用', detail: 'loc 按标签、iloc 按位置；先想清楚再写。' }],
    positiveLessons: [{ title: '用 df.info() 先体检再动手', detail: '先看缺失和类型，清洗方向立刻清晰。' }],
    nextSuggestion: '找一份真实脏数据完整清洗一遍。'
  }
];

const experiences = [];
reviews.forEach((r) => {
  r.errorLessons.forEach((l, i) => experiences.push({ id: `exp${r.id}e${i}`, type: 'error', title: l.title, detail: l.detail, source: `复盘·${r.stageName}`, at: r.at }));
  r.positiveLessons.forEach((l, i) => experiences.push({ id: `exp${r.id}p${i}`, type: 'positive', title: l.title, detail: l.detail, source: `复盘·${r.stageName}`, at: r.at }));
});

// 写入新的种子计划（多计划架构：新增一条示例计划）
const session = {  id: `pseed${crypto.randomBytes(3).toString('hex')}`,
  userId,
  status: 'planned',
  goal: {
    text: '学会 Python 数据分析，能独立完成销售数据的清洗、统计和可视化',
    levelDesc: '会一点 Excel，完全没写过代码，大学学过一点统计',
    dailyHours: 2,
    totalWeeks: 4
  },
  diagnosisChat: [
    { role: 'assistant', content: '嘿，最近忙啥呢？我有个朋友在超市做运营，天天面对一堆销售表格——你平时遇到密密麻麻的数据会先从哪一步下手整理呀？', ts: daysAgo(30, 9) },
    { role: 'user', content: '平时用 Excel 拉过销售表，会用 SUM 和 VLOOKUP，数据透视表不太熟，也没写过代码', ts: daysAgo(30, 9) },
    { role: 'assistant', content: '了解啦，会用 SUM 和 VLOOKUP 说明你有数据处理底子了，代码这块咱们慢慢补。', ts: daysAgo(30, 9) }
  ],
  diagnosis: {
    level: '入门', percent: 18,
    mastered: ['Excel 基础函数', '基本统计概念'],
    weak: ['编程基础', '数据透视表', 'pandas 与可视化'],
    highlights: ['会用 SUM 和 VLOOKUP 处理销售表'],
    notes: '有表格思维但零代码经验，适合从 Python 基础切入并类比 Excel 教学。'
  },
  plan,
  notes,
  quizzes,
  reviews,
  experiences,
  createdAt: daysAgo(30, 9),
  updatedAt: new Date().toISOString()
};

// 写入新的种子计划（多计划架构：新增一条示例计划）
createPlan(session);

console.log(`✔ 演示账号已就绪: ${USERNAME} / ${PASSWORD}  (userId=${userId})`);
console.log(`✔ 示例计划已写入: ${session.id}《${plan.title}》`);
console.log('  含 4 阶段路径、3 次测验、2 阶段笔记与复盘、多条经验，时间跨度近 30 天');
console.log(`✔ 该用户当前计划总数: ${listPlanRows(userId).length}`);
