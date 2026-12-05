// 调试脚本：用线上同款预审提示词调用 DeepSeek，扫描原始 JSON 里的异常引号
import 'dotenv/config';
import { personaSystem, realQuizGradePrompt } from '../server/prompts.js';

const stage = { id: 's2', name: 'pandas数据清洗', topics: [
  { id: 's2t1', name: 'Series与DataFrame', mastery: 55, hours: 2 },
  { id: 's2t2', name: '数据读取与保存', mastery: 48, hours: 3 },
  { id: 's2t3', name: '缺失值与重复值处理', mastery: 40, hours: 4 },
  { id: 's2t4', name: '数据类型转换与字符串处理', mastery: 22, hours: 3 },
  { id: 's2t5', name: '数据筛选与排序', mastery: 18, hours: 3 },
  { id: 's2t6', name: '数据筛选与排序专项巩固', mastery: 0, hours: 2 }
] };
const question = { title: '如果利用pandas处理多列数据条件筛选？', url: 'https://www.zhihu.com/question/457214394' };
const answer =
  '先说结论：多列条件筛选用布尔索引组合最直接，例如 df[(df.区域=="华东") & (df.销售额>5000)]。要点：条件之间用 & 连接且各自加括号；不能用 and/or；条件多时先命名成 mask 再组合。如果组合经常复用可以用 query 写成 df.query("销售额 > 5000 and 区域 == "华东"")，更接近自然语言。';

const sysContent =
  personaSystem('知乎回答预审官', '按知乎社区的回答标准为学生草稿做预审。只输出 json。') +
  '\n\n【输出格式要求】你必须输出一个单独的、合法的 JSON 对象（json），不要输出任何解释性文字，不要输出 markdown 代码块以外的内容，所有字符串使用中文。注意 JSON 字符串内部不能出现未转义的换行或引号。';
const user = realQuizGradePrompt({ stage, question, answer });

const res = await fetch((process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com') + '/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.DEEPSEEK_API_KEY },
  body: JSON.stringify({
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    messages: [
      { role: 'system', content: sysContent },
      { role: 'user', content: user }
    ],
    temperature: 0.3,
    response_format: { type: 'json_object' },
    stream: false
  })
});
const data = await res.json();
const text = data.choices?.[0]?.message?.content ?? '';

try {
  JSON.parse(text);
  console.log('✅ 本次原始输出一次解析成功（长度', text.length, '）');
} catch (e) {
  console.log('❌ 解析失败:', e.message);
}

// 字符串感知状态机：找第一个「字符串闭合后，下一个非空白字符不是合法结构符」的位置
let inStr = false;
const suspicious = [];
for (let i = 0; i < text.length; i++) {
  const ch = text[i];
  if (inStr && ch === '\\') { i++; continue; }
  if (ch === '"') {
    if (!inStr) { inStr = true; continue; }
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j])) j++;
    const next = text[j];
    if (next !== ',' && next !== '}' && next !== ']' && next !== ':' && next !== undefined) {
      suspicious.push({ at: i, next, ctx: text.slice(Math.max(0, i - 50), i + 50) });
      if (suspicious.length >= 3) break;
    }
    inStr = false;
  }
}
console.log('可疑引号数量（前3个）:');
for (const s of suspicious) {
  console.log('位置', s.at, '| 下一字符:', JSON.stringify(s.next));
  console.log('  上下文:', JSON.stringify(s.ctx));
}
if (suspicious.length === 0) console.log('未发现异常引号（损坏是其他形态），尾部 200 字：', JSON.stringify(text.slice(-200)));
