// 笔记 PDF 导入导出：
// 导出 = 按知识点（所属阶段）与来源筛选 → 构建打印视图 → 调起浏览器"打印/另存为 PDF"
// 导入 = pdf.js 提取文本 → 预览确认 → 追加到当前阶段笔记（后端消毒防 XSS）
import { api } from '../api.js';
import { el, esc, toast, showOverlay, hideOverlay, md, kanshan, APP_NAME } from '../ui.js';

/* ================= 导出 ================= */

// 打开导出配置面板：按知识点（所属阶段）与来源筛选
export function openExportModal(session) {
  if (!session?.plan) {
    toast('先生成学习路径，才有笔记可导出', 'err');
    return;
  }
  const plan = session.plan;
  closeModal();
  const stageRows = plan.stages
    .map((s) => {
      const note = session.notes[s.id] || {};
      const hasRaw = Boolean(note.raw && note.raw.trim());
      const hasOrg = Boolean(note.organized && note.organized.trim());
      return `
      <div class="exp-stage-group" data-stage="${esc(s.id)}">
        <label class="exp-stage-row">
          <input type="checkbox" class="exp-stage-ck" data-stage="${esc(s.id)}" checked />
          <span class="exp-stage-name">${esc(s.name)}</span>
          <span class="exp-stage-meta">${fmtRange(s)} · ${s.topics.length} 知识点 · ${hasRaw ? '有笔记' : '无笔记'}</span>
        </label>
        <div class="exp-topics">
          ${s.topics.map((t) => `<span class="exp-topic-chip">${esc(t.name)} ${t.mastery}%</span>`).join('')}
        </div>
      </div>`;
    })
    .join('');

  const modal = el(`
    <div class="modal-mask">
      <div class="modal">
        <div class="modal-head">
          <h3>📤 导出笔记 PDF · ${esc(plan.title)}</h3>
          <button class="modal-close" title="关闭">✕</button>
        </div>
        <p class="modal-hint">选择阶段和笔记来源。生成后在打印窗口选择「另存为 PDF」。</p>
        <div class="exp-stages">${stageRows}</div>
        <div class="exp-source-row">
          <span class="exp-source-label">内容来源：</span>
          <label><input type="checkbox" class="exp-src-raw" checked /> ✍️ 我的笔记</label>
          <label><input type="checkbox" class="exp-src-org" checked /> 🐾 看山的整理结果</label>
        </div>
        <div class="modal-foot">
          <button class="btn btn-outline" data-act="cancel">取消</button>
          <button class="btn btn-primary" data-act="generate">📄 生成 PDF</button>
        </div>
      </div>
    </div>`);

  document.body.appendChild(modal);
  modal.querySelector('.modal-close').addEventListener('click', () => modal.remove());
  modal.querySelector('[data-act="cancel"]').addEventListener('click', () => modal.remove());
  modal.querySelector('.exp-source-row label:nth-of-type(2)').addEventListener('click', markDirty);

  modal.querySelector('[data-act="generate"]').addEventListener('click', () => {
    const selected = [...modal.querySelectorAll('.exp-stage-ck:checked')].map((c) => c.dataset.stage);
    if (selected.length === 0) {
      toast('至少勾选一个阶段', 'err');
      return;
    }
    const wantRaw = modal.querySelector('.exp-src-raw').checked;
    const wantOrg = modal.querySelector('.exp-src-org').checked;
    if (!wantRaw && !wantOrg) {
      toast('至少选择一种内容来源', 'err');
      return;
    }
    modal.remove();
    exportNotes(session, selected, wantRaw, wantOrg);
  });
}

function fmtRange(s) {
  return s.start ? `${s.start} ~ ${s.end}` : '未排期';
}

function markDirty(e) {
  e.preventDefault();
}

async function exportNotes(session, selectedStageIds, wantRaw, wantOrg) {
  const plan = session.plan;
  showOverlay('看山正在疯狂尝试往一份空白 PDF 里面注入大量的知识', '把知识装订成册，马上就好…', 'typing');
  try {
    // 给看山的努力一个出场时间（构建本身是瞬时的）
    await new Promise((r) => setTimeout(r, 900));

    const stages = plan.stages.filter((s) => selectedStageIds.includes(s.id));
    const sections = stages
      .map((s) => {
        const note = session.notes[s.id] || {};
        const rawPart =
          wantRaw
            ? `<h3 class="pv-sub">✍️ 我的笔记</h3>
               ${
                 note.raw && note.raw.trim()
                   ? `<div class="pv-note">${esc(note.raw)}</div>`
                   : '<p class="pv-empty">（本阶段暂无笔记）</p>'
               }`
            : '';
        const orgPart =
          wantOrg
            ? `<h3 class="pv-sub">🐾 看山的整理结果</h3>
               ${
                 note.organized && note.organized.trim()
                   ? `<div class="md-body pv-org">${md(note.organized)}</div>`
                   : '<p class="pv-empty">（本阶段未生成整理结果）</p>'
               }`
            : '';
        return `
      <section class="pv-stage">
        <h2 class="pv-stage-title">${esc(s.name)}</h2>
        <p class="pv-stage-meta">${s.start ? `${s.start} ~ ${s.end}（${s.weeks} 周）` : ''} · 里程碑：${esc(s.milestone || '—')}</p>
        <div class="pv-topics">${s.topics.map((t) => `<span class="pv-topic">${esc(t.name)}（${t.mastery}%）</span>`).join('')}</div>
        ${rawPart}
        ${orgPart}
      </section>`;
      })
      .join('');

    const pv = document.getElementById('print-view');
    if (!pv) throw new AIErrorLike('打印视图容器缺失，请刷新页面');
    pv.innerHTML = `
    <div class="pv-cover">
      <div class="pv-cover-mascot">${kanshan('idle', 96)}</div>
      <h1>${esc(plan.title)} · 学习笔记手册</h1>
      <p>「${esc(APP_NAME)}」· 生成于 ${new Date().toLocaleString('zh-CN')} · 装订by看山</p>
      <p class="pv-cover-sub">共 ${stages.length} 个阶段 / ${stages.reduce((x, s) => x + s.topics.length, 0)} 个知识点</p>
    </div>
    ${sections}
    <div class="pv-end">— 本手册由「${esc(APP_NAME)}」与刘看山（© 知乎）共同整理 —</div>`;

    hideOverlay();
    toast('看山已把知识装订成册！请在打印对话框中选择「另存为 PDF」', 'ok');
    setTimeout(() => window.print(), 300);
  } catch (err) {
    hideOverlay();
    toast('看山没能在 PDF 上站稳：' + (err?.message || '生成失败'), 'err');
  }
}

// 局部错误标记（避免引入 AIError 到前端）
function AIErrorLike(message) {
  const e = new Error(message);
  e.name = 'AILike';
  return e;
}

/* ================= 导入 ================= */

// 从 PDF 提取文本并追加到指定阶段笔记（afterApply(newRaw) 用于同步编辑器）
// file 可选：不传则弹出文件选择器；传 File 对象则直接解析（便于测试）
export async function importPDFFlow(stage, getMarkdown, applyToEditor, file = null) {
  if (!window.pdfjsLib) {
    toast('PDF 组件未加载完成，请刷新页面后重试', 'err');
    return;
  }
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js';

  if (!file) {
    file = await pickPdfFile();
    if (!file) return;
  }

  showOverlay('看山正在疯狂啃这份 PDF', '把知识嚼碎了喂给你，稍等…', 'typing');
  try {
    const buf = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
    let text = '';
    for (let p = 1; p <= pdf.numPages; p += 1) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      text += `\n\n—— 第 ${p} 页 ——\n` + tc.items.map((i) => i.str).join(' ');
    }
    hideOverlay();

    const cleanName = file.name.replace(/\.pdf$/i, '');
    openImportPreview(stage, getMarkdown, applyToEditor, cleanName, pdf.numPages, text.trim() || '（未能提取到文本，可能是扫描版 PDF）');
  } catch (err) {
    hideOverlay();
    toast('看山啃不动这份 PDF：' + (err?.message || '解析失败'), 'err');
  }
}

function pickPdfFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf,.pdf';
    input.addEventListener('change', () => resolve(input.files?.[0] || null));
    // 用户取消选择时 change 不触发，窗口聚焦后兜底置空
    window.addEventListener('focus', function onFocus() {
      window.removeEventListener('focus', onFocus);
      setTimeout(() => resolve(input.files?.[0] || null), 300);
    }, { once: true });
    input.click();
  });
}

function openImportPreview(stage, getMarkdown, applyToEditor, fileName, pages, text) {
  closeModal();
  const modal = el(`
    <div class="modal-mask">
      <div class="modal modal-lg">
        <div class="modal-head">
          <h3>📥 导入预览 · ${esc(fileName)}（${pages} 页）</h3>
          <button class="modal-close" title="关闭">✕</button>
        </div>
        <p class="modal-hint">修改提取的文本，确认后追加到「${esc(stage.name)}」的笔记末尾。</p>
        <label for="pdf-preview-text" class="pdf-preview-label">提取的文本</label>
        <textarea class="pdf-preview" id="pdf-preview-text">${esc(text)}</textarea>
        <div class="modal-foot">
          <button class="btn btn-outline" data-act="cancel">取消</button>
          <button class="btn btn-primary" data-act="append">➕ 追加到本阶段笔记</button>
        </div>
      </div>
    </div>`);

  document.body.appendChild(modal);
  modal.querySelector('.modal-close').addEventListener('click', () => modal.remove());
  modal.querySelector('[data-act="cancel"]').addEventListener('click', () => modal.remove());
  modal.querySelector('[data-act="append"]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const imported = modal.querySelector('#pdf-preview-text').value.trim();
    if (!imported) {
      toast('没有可追加的内容', 'err');
      return;
    }
    btn.disabled = true;
    showOverlay('看山正在把知识拌进你的笔记…', '', 'typing');
    try {
      const base = (getMarkdown() || '').trim();
      const newRaw = `${base}\n\n## 📥 PDF 导入：《${fileName}》（${pages} 页）\n\n${imported}`;
      await api.saveNotes(stage.id, newRaw);
      applyToEditor(newRaw);
      hideOverlay();
      modal.remove();
      toast(`看山啃完了！${pages} 页知识已加进笔记`, 'ok');
    } catch (err) {
      hideOverlay();
      toast(err.message, 'err');
      btn.disabled = false;
    }
  });
}

export function closeModal() {
  document.querySelectorAll('.modal-mask').forEach((m) => m.remove());
}
