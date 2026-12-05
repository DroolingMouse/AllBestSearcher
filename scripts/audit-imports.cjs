// 临时审计脚本（跑完即删）：找出「使用了本地模块导出名但未 import」的运行期未定义引用。
// v2：排除本文件自身定义的名字（函数/const/let/class，含未导出的内层声明），并剥离注释避免误报。
const fs = require('fs');
const path = require('path');

const dir = 'server';
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')      // 块注释
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1'); // 行注释（不误伤字符串里的协议 //，粗略即可）
}

// 收集文件内"以任意形式声明过"的名字（导出与否都算，含 import 进来的）
function declaredNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from/g)) {
    for (const n of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop().trim()).filter(Boolean)) names.add(n);
  }
  for (const m of src.matchAll(/import\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  return names;
}

const exportsOf = {};
const declaredOf = {};
const cleanOf = {};
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s+const\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  exportsOf[f] = names;
  declaredOf[f] = declaredNames(src);
  cleanOf[f] = stripComments(src);
}

const problems = [];
for (const f of files) {
  const declared = declaredOf[f];
  for (const other of files) {
    if (other === f) continue;
    for (const name of exportsOf[other]) {
      if (declared.has(name)) continue;
      const re = new RegExp(`(?<![\\w$.'"\`])${name}(?=\\s*\\()`, 'g');
      if (re.test(cleanOf[f])) problems.push(`${f}: 使用了 ${name}（${other} 的导出）但未 import`);
    }
  }
}

if (problems.length) {
  console.log('发现未导入引用：');
  for (const p of problems) console.log('  ✘', p);
  process.exit(1);
}
console.log('OK: 全部 server 模块无「使用本地导出但未 import」的问题');
