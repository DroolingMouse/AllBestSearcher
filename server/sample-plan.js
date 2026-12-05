// 示例计划：新账号首次进入时自动注入一份内容齐全的示例数据，
// 让评委/新用户登录即能浏览全部流程效果（路径/笔记/测验成绩/掌握度/复盘/经验/学习地图）。
// 示例计划就是一条普通计划（标题带「示例」前缀），可正常删除；不会覆盖用户自建的计划。
import { createPlan as dbCreatePlan, countPlans, getFlag as storeGetFlag, setFlag as storeSetFlag } from './store.js';

const seededUsers = new Set(); // 进程内记忆，避免每次 /state 都查库

const HOUR = 3600 * 1000;
const at = (offsetHours) => new Date(Date.now() + offsetHours * HOUR).toISOString();
// 时间轴：账号 3 天前创建，事件分布在 1~3 天前，像真实使用过的样子
const T0 = -72, T1 = -48, T2 = -24;

export function buildSampleSession(userId) {
  const planId = `sample_${userId}`;
  const s1t1 = '环境搭建与 Jupyter 上手';
  const s1t2 = '变量、列表与字典';
  const s1t3 = '读取 Excel 与 CSV';
  const s2t1 = '缺失值与重复值处理';
  const s2t2 = '分组统计与透视表';
  const s2t3 = '图表入门：从柱状图开始';

  const session = {
    id: planId,
    userId,
    status: 'planned',
    goal: {
      text: '三周入门 Python 数据分析，能独立完成销售数据的清洗、统计和可视化',
      levelDesc: '会一点 Excel（会用函数和透视表），完全没写过代码',
      dailyHours: 2,
      totalWeeks: 3,
      band: 'diagnose',
      askFirst: false,
      sample: true
    },
    diagnosisChat: [
      { role: 'assistant', content: '谢邀～先聊聊你的日常：现在工作里的数据分析，你是纯用 Excel 拖透视表，还是也写过一点公式之外的自动化？', ts: at(T0 + 1) },
      { role: 'user', content: '纯 Excel，函数会用一些，透视表熟练，代码完全没碰过，但很想摆脱每天手动复制粘贴。', ts: at(T0 + 2) },
      { role: 'assistant', content: '明白了，Excel 底子是很好的跳板。那你理想中的"学会"是什么样子？比如独立跑完一份月度销售报告？', ts: at(T0 + 3) },
      { role: 'user', content: '对，能自己把月报从数据到图表整个跑出来就行。', ts: at(T0 + 4) }
    ],
    diagnosis: {
      level: '入门',
      percent: 35,
      mastered: ['Excel 基础操作', '透视表与常用函数'],
      weak: ['Python 基础语法', '数据可视化', '编程环境使用'],
      highlights: ['透视表熟练，说明对数据汇总的直觉很好', '目标场景描述具体'],
      notes: 'Excel 用户转 Python 数据分析的最佳起点：复用其透视表直觉映射到 groupby，先搭好环境避免劝退。'
    },
    plan: {
      title: '示例 · Python 数据分析',
      summary: '从 Excel 用户平滑过渡到 Python 数据分析，三周走完"读数 → 清洗 → 可视化"。',
      advice: '示例计划：你已经看过一遍完整流程的样子了——现在点「新建学习计划」创建真正属于你的，或直接在这条上继续体验。',
      createdAt: at(T0),
      stages: [
        {
          id: 's1',
          name: 'Excel 到 Python 的第一步',
          goal: '搭好环境，用 Python 读完你的第一份表格',
          weeks: 1,
          milestone: '独立把一份 Excel 销售表读入并打印统计摘要',
          resources: ['官方文档：pandas 读写文件', 'B 站系统课：Python 入门', '练习数据集：销售明细样例'],
          topics: [
            { id: 's1t1', name: s1t1, hours: 4, why: '环境是第一步，绕开最容易劝退的安装坑', mastery: 85, todos: [{ text: '安装 Anaconda 并打开 Jupyter', done: true }, { text: '跑通第一个 print 与读取文件的单元格', done: true }] },
            { id: 's1t2', name: s1t2, hours: 4, why: '变量与容器是一切代码的地基', mastery: 78, todos: [{ text: '完成列表与字典小练习', done: true }] },
            { id: 's1t3', name: s1t3, hours: 4, why: '直接对接你的 Excel 老本行，成就感最快', mastery: 72, todos: [{ text: '把一份真实销售表读入 DataFrame', done: true }] }
          ],
          start: at(T1),
          end: at(T1 + 168),
          status: 'reviewed',
          openedAt: at(T1)
        },
        {
          id: 's2',
          name: '数据清洗与统计入门',
          goal: '把"脏数据"洗干净，学会按维度汇总',
          weeks: 1,
          milestone: '完成一份含缺失值处理的清洗脚本',
          resources: ['官方文档：pandas 数据清洗', '知乎讨论：Excel 透视表 ↔ groupby 对照'],
          topics: [
            { id: 's2t1', name: '缺失值与重复值处理', hours: 4, why: '真实数据永远是脏的', mastery: 35 },
            { id: 's2t2', name: '分组统计与透视表', hours: 4, why: '把你 Excel 的透视表直觉映射到 groupby', mastery: 42 },
            { id: 's2t3', name: '图表入门：从柱状图开始', hours: 3, why: '第一张图最有成就感', mastery: 28 }
          ],
          start: at(T2),
          end: at(T2 + 168),
          status: 'tested',
          openedAt: at(T2)
        },
        {
          id: 's3',
          name: '可视化与结论表达',
          goal: '从数据到结论，产出一份完整月度分析',
          weeks: 1,
          milestone: '交付一份"数据 + 图表 + 结论"的月度分析笔记本',
          resources: ['官方文档：Matplotlib 图表库', '案例：电商月度分析实战'],
          topics: [
            { id: 's3t1', name: 'Matplotlib 常用图表', hours: 4, why: '让数据开口说话', mastery: 0 },
            { id: 's3t2', name: '从图表到结论的表达', hours: 3, why: '分析的最后一步是说服别人', mastery: 0 }
          ],
          start: null,
          end: null,
          status: 'pending'
        }
      ],
      lastAdjust: null,
      adjustCount: 0
    },
    notes: {
      s1: {
        raw: '## 第一天笔记\n- Anaconda 装好了，Jupyter 就是网页版的笔记本\n- DataFrame 可以理解为"带表头的二维表格"\n- read_excel 直接把销售表读进来，比想象中简单\n\n### 疑问\n- groupby 到底怎么用？和透视表像在哪？',
        organized: '## 已掌握\n- 环境搭建与 Jupyter 基本操作\n- DataFrame = 带表头的二维表格\n\n## 待解决\n- groupby 与 Excel 透视表的映射关系（维度/值/聚合方式一一对应）\n\n## 下一步\n- 用 groupby 重做一遍你熟悉的月度透视表',
        updatedAt: at(T1 + 20),
        gaps: {
          summary: '基础语法已上手，主要缺口在分组聚合的心智模型。',
          gaps: [{ topic: s1t2, desc: '对字典与聚合的对应关系还不够熟', severity: '中', suggestion: '用 groupby 重做一个你熟悉的透视表案例' }]
        }
      },
      s2: {
        raw: 'dropna 不能乱用，先想清楚缺失代表什么\n duplicated 标记重复行要先排序',
        updatedAt: at(T2 + 10)
      }
    },
    quizzes: [
      {
        id: 'quiz_sample1',
        stageId: 's1',
        mode: 'questions',
        status: 'graded',
        startedAt: at(T1 + 40),
        config: { choice: 2, judge: 1, short: 1 },
        strictness: '适中',
        questions: [
          { id: 'q1', type: 'choice', topic: s1t1, difficulty: '易', question: '在 Jupyter Notebook 中，运行当前单元格的快捷方式是？', options: ['A. Shift + Enter', 'B. Ctrl + S', 'C. F5'], reference: 'Shift + Enter 运行并跳到下一格' },
          { id: 'q2', type: 'judge', topic: s1t2, difficulty: '易', question: 'Python 的列表（list）索引从 1 开始。', options: [], reference: '错误：索引从 0 开始' },
          { id: 'q3', type: 'short', topic: s1t3, difficulty: '中', question: '写出把 Excel 文件 sales.xlsx 读入 DataFrame 的一行代码。', options: [], reference: 'pd.read_excel("sales.xlsx")' }
        ],
        answers: [
          { qid: 'q1', answer: 'A. Shift + Enter' },
          { qid: 'q2', answer: '错误' },
          { qid: 'q3', answer: 'df = pd.read_excel("sales.xlsx")' }
        ],
        result: {
          gradedAt: at(T1 + 46),
          overall: { score: 82, summary: '基础概念扎实，代码书写规范；对索引边界还可以再抠细一点。' },
          topicScores: [
            { topic: s1t1, score: 90, comment: '环境与快捷键掌握熟练' },
            { topic: s1t2, score: 80, comment: '列表字典理解到位' },
            { topic: s1t3, score: 76, comment: '读文件已会，注意路径写法' }
          ],
          wrongPoints: [{ topic: s1t2, mistake: '切片边界偶有 off-by-one', lesson: '记住左闭右开：lst[1:3] 取第 2、3 个' }],
          masteryUpdate: { applied: true, reason: '', topics: [] }
        }
      },
      {
        id: 'quiz_sample2',
        stageId: 's2',
        mode: 'questions',
        status: 'graded',
        startedAt: at(T2 + 30),
        config: { choice: 2, short: 1 },
        strictness: '严格',
        questions: [
          { id: 'q1', type: 'choice', topic: '缺失值与重复值处理', difficulty: '中', question: '下列哪种情况适合直接 dropna 删除缺失行？', options: ['A. 关键字段缺失且无法补全', 'B. 销售额缺失但可以从发票补'], reference: 'A：关键字段缺失且无法补全时才删' },
          { id: 'q2', type: 'short', topic: '分组统计与透视表', difficulty: '中', question: '用 groupby 统计每个地区的销售总额，写出核心代码。', options: [], reference: 'df.groupby("地区")["销售额"].sum()' }
        ],
        answers: [
          { qid: 'q1', answer: 'A. 关键字段缺失且无法补全' },
          { qid: 'q2', answer: 'df.groupby("地区").sum()' }
        ],
        result: {
          gradedAt: at(T2 + 36),
          overall: { score: 48, summary: '清洗概念对了，但 groupby 的列选择语法还不熟，需要专项练习。' },
          topicScores: [
            { topic: '缺失值与重复值处理', score: 70, comment: '删除策略判断正确' },
            { topic: '分组统计与透视表', score: 26, comment: 'groupby 后未选列，语法需巩固' }
          ],
          wrongPoints: [{ topic: '分组统计与透视表', mistake: 'groupby 后直接 .sum() 没有指定统计哪一列', lesson: 'groupby("维度")["指标"].agg() 三段式要记牢' }],
          masteryUpdate: { applied: true, reason: '', topics: [] }
        }
      }
    ],
    reviews: [
      {
        id: 'review_sample1',
        stageId: 's1',
        stageName: 'Excel 到 Python 的第一步',
        at: at(T1 + 50),
        summary: '第一阶段完成得很扎实：环境一次装好，三个知识点掌握度都在 70 以上。 Excel 直觉是你的优势，继续把"表格思维"翻译成代码思维。',
        errorLessons: [{ title: '切片边界 off-by-one', detail: 'lst[1:3] 是左闭右开，取第 2、3 个元素' }],
        positiveLessons: [{ title: '先跑官方最小例子再改', detail: '环境搭建一次成功，就是这个方法论的功劳' }],
        nextSuggestion: '第二阶段重点补 groupby 语法，把你 Excel 的透视表逐个翻译成代码。'
      }
    ],
    experiences: [
      { id: 'exp_sample1', type: 'positive', title: '先跑官方最小例子再改', detail: '环境搭建一次成功的功劳', source: '复盘·Excel 到 Python 的第一步', at: at(T1 + 50) },
      { id: 'exp_sample2', type: 'error', title: 'groupby 三段式：维度→指标→聚合', detail: 'groupby("地区")["销售额"].sum()，漏掉中间的列选择是最常见错误', source: '复盘·Excel 到 Python 的第一步', at: at(T1 + 50) }
    ],
    createdAt: at(T0),
    updatedAt: at(T2 + 40)
  };

  // 学习路线（云南线，与三阶段一一对应；经纬度来自 geo.js 的近似坐标）
  session.plan.route = {
    province: '云南',
    intro: '从春城昆明出发，经苍山洱海到大理，最终在丽江把这份分析收个尾。',
    stations: [
      { stageId: 's1', stageName: 'Excel 到 Python 的第一步', place: '昆明', lon: 102.8, lat: 25.0, blurb: '在春城搭好环境，读入第一份销售表。' },
      { stageId: 's2', stageName: '数据清洗与统计入门', place: '大理', lon: 100.2, lat: 25.6, blurb: '苍山脚下洗数据，把透视表直觉翻译成 groupby。' },
      { stageId: 's3', stageName: '可视化与结论表达', place: '丽江', lon: 100.2, lat: 26.9, blurb: '在古城完成第一份带图表的月度分析。' }
    ]
  };

  return session;
}

/* ---------------- 注入入口（幂等） ----------------
   新账号（含知乎登录自动建号）首次进入时注入示例计划；标记 sample_seeded 后不再重复。
   已有计划的账号（老用户）只打标记、不打扰。 */
export function ensureSamplePlan(userId) {
  if (seededUsers.has(userId)) return null;
  let skip = false;
  try {
    skip = storeGetFlag(userId, 'sample_seeded') === '1';
    if (!skip && countPlans(userId) > 0) skip = true; // 老用户/已有计划的账号不打扰
  } catch {
    skip = false;
  }
  if (skip) {
    seededUsers.add(userId);
    return null;
  }
  try {
    const session = buildSampleSession(userId);
    dbCreatePlan(session);
    storeSetFlag(userId, 'sample_seeded', '1');
    seededUsers.add(userId);
    console.log(`[sample] 已为新账号 ${userId} 注入示例计划《${session.plan.title}》`);
    return session;
  } catch (err) {
    console.warn(`[sample] 示例计划注入失败（不影响账号）: ${err?.message}`);
    return null;
  }
}
