// DeepSeek API 封装：密钥从环境变量读取（.env），绝不写入代码
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const API_KEY = process.env.DEEPSEEK_API_KEY || '';

export class AIError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AIError';
  }
}

function ensureKey() {
  if (!API_KEY) {
    throw new AIError('未配置 DEEPSEEK_API_KEY，请复制 .env.example 为 .env 并填入密钥');
  }
}

async function rawChat({ messages, temperature = 1.0, json = false, timeoutMs = 180000, maxTokens }) {
  ensureKey();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        messages,
        temperature,
        stream: false,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        ...(maxTokens ? { max_tokens: maxTokens } : {})
      }),
      signal: ctrl.signal
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AIError(`DeepSeek 请求失败（HTTP ${res.status}）：${text.slice(0, 300)}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new AIError('DeepSeek 返回内容为空');
    }
    return content;
  } catch (err) {
    if (err?.name === 'AbortError') throw new AIError('DeepSeek 请求超时，请稍后重试');
    if (err instanceof AIError) throw err;
    throw new AIError(`DeepSeek 请求异常：${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

// 兜底修复：模型常把未转义的英文双引号写进 JSON 字符串值（如代码片段 df.query("x")）。
// 逐字符扫描——字符串内遇到引号时，看下一个非空白字符：是 , } ] : 则视为字符串结束，否则转义为内嵌引号
function escapeEmbeddedQuotes(t) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < t.length; i += 1) {
    const ch = t[i];
    if (inStr && ch === '\\') {
      out += ch + (t[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (ch === '"') {
      if (!inStr) {
        inStr = true;
        out += ch;
        continue;
      }
      let j = i + 1;
      while (j < t.length && /\s/.test(t[j])) j += 1;
      const next = t[j];
      if (next === ',' || next === '}' || next === ']' || next === ':' || next === undefined) {
        inStr = false;
        out += ch;
      } else {
        out += '\\"';
      }
      continue;
    }
    out += ch;
  }
  return out;
}

// 括号配平兜底：模型常少写外层闭合括号（如整体嵌进 overall 后少一个 }）。
// 字符串感知扫描出未闭合栈，按逆序补齐闭合符
function closeUnbalanced(t) {
  const stack = [];
  let inStr = false;
  for (let i = 0; i < t.length; i += 1) {
    const ch = t[i];
    if (inStr) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  if (stack.length === 0) return null;
  return t + stack.reverse().map((c) => (c === '{' ? '}' : ']')).join('');
}

// 宽松解析 JSON：容忍 markdown 代码块包裹、前后杂文本；依次尝试大括号截取 → 括号配平 → 内嵌引号修复
export function parseJsonLoose(text) {
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    /* 尝试截取首尾大括号 */
  }
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  const sliced = s >= 0 && e > s ? t.slice(s, e + 1) : t;
  try {
    return JSON.parse(sliced);
  } catch {
    /* 尝试结构修复 */
  }
  // 修复 1：补齐缺失的闭合括号
  const closed = closeUnbalanced(sliced);
  if (closed) {
    try {
      return JSON.parse(closed);
    } catch {
      /* 尝试引号修复 */
    }
  }
  // 修复 2：转义字符串值内未转义的英文双引号
  try {
    return JSON.parse(escapeEmbeddedQuotes(sliced));
  } catch {
    /* 尝试组合修复 */
  }
  if (closed) {
    try {
      return JSON.parse(escapeEmbeddedQuotes(closed));
    } catch {
      /* 全部放弃 */
    }
  }
  throw new AIError('AI 返回的 JSON 无法解析');
}

// 纯文本对话（用于闲聊式回复、Markdown 整理结果）
export async function chatText({ system, messages = [], temperature = 1.0, timeoutMs, maxTokens }) {
  const list = system ? [{ role: 'system', content: system }, ...messages] : messages;
  return rawChat({ messages: list, temperature, timeoutMs, maxTokens });
}

// 结构化 JSON 对话：JSON Mode + 解析失败自动重试 + 让 AI 自修复上次的坏输出
export async function chatJSON({ system, user, temperature = 0.3, timeoutMs, maxAttempts = 3, maxTokens }) {
  const sysContent =
    `${system}\n\n【输出格式要求】你必须输出一个单独的、合法的 JSON 对象（json），` +
    '不要输出任何解释性文字，不要输出 markdown 代码块以外的内容，所有字符串使用中文。' +
    '注意 JSON 字符串内部不能出现未转义的换行或引号。';
  const messages = [
    { role: 'system', content: sysContent },
    { role: 'user', content: user }
  ];
  let lastErr;
  let lastText = '';
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    // 重试率监控：attempt>0 即代表上一轮输出损坏/解析失败，条数用于改造前后对比（见完成标准）
    if (attempt > 0) console.warn(`[chatJSON] 第 ${attempt + 1}/${maxAttempts} 次尝试（上一轮输出异常，自动重试）`);
    try {
      const text = await rawChat({ messages, temperature, json: true, timeoutMs, maxTokens });
      lastText = text;
      return parseJsonLoose(text);
    } catch (err) {
      lastErr = err;
      // 前两次失败后，把坏输出贴回去让模型修复
      if (attempt >= 1) {
        const assistantMsg = { role: 'assistant', content: lastText.slice(0, 4000) || '（空输出）' };
        if (messages[messages.length - 1].role === 'user' && /修复/.test(messages[messages.length - 1].content)) {
          messages[messages.length - 2] = assistantMsg;
        } else {
          messages.push(assistantMsg);
          messages.push({
            role: 'user',
            content: '你上一次的输出不是合法 JSON 且无法解析。请重新输出修复后的完整 JSON，只输出 JSON 本身。'
          });
        }
      }
    }
  }
  throw lastErr;
}

// 流式对话（SSE 逐字）：onText(fullSoFar) 每收到增量就回调累计全文，返回完整文本
export async function chatStream({ system, user, messages = [], temperature = 0.8, timeoutMs = 180000, onText }) {
  ensureKey();
  const list = system
    ? [{ role: 'system', content: system }, ...(messages.length ? messages : [{ role: 'user', content: user }])]
    : messages;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let full = '';
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({ model: MODEL, messages: list, temperature, stream: true }),
      signal: ctrl.signal
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AIError(`DeepSeek 请求失败（HTTP ${res.status}）：${text.slice(0, 300)}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const delta = JSON.parse(payload)?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            full += delta;
            onText?.(full);
          }
        } catch {
          /* 跳过不完整行 */
        }
      }
    }
    return full;
  } catch (err) {
    if (err?.name === 'AbortError') throw new AIError('DeepSeek 请求超时，请稍后重试');
    if (err instanceof AIError) throw err;
    throw new AIError(`DeepSeek 流式请求异常：${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

// 从流式全文中拆出“正文 + 标记后面的 JSON 元数据”
// AI 被要求输出：正文文本 ... 换行 @@MARKER@@{...json...}
export function splitStreamOutput(full, marker) {
  const idx = full.indexOf(marker);
  if (idx < 0) return { text: full.trim(), raw: null };
  return {
    text: full.slice(0, idx).trim(),
    raw: full.slice(idx + marker.length).trim()
  };
}
