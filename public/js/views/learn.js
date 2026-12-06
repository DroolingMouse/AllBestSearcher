// 阶段学习页：Markdown 富文本笔记（Toast UI Editor）+ AI 整理 + 知识缺口检测
import { api } from '../api.js';
import {el, esc, toast, showOverlay, hideOverlay, masteryBar, stageStatusChip, md, fmtDate, getTheme, kanshan, zhihuResourcesHtml, avgMastery, debounce, stageResourcesHtml } from '../ui.js';
import { openExportModal, importPDFFlow } from './notes-pdf.js';

export function renderLearn(session, navigate, refresh, stageId) {
  const main = document.getElementById('main');
  const stage = session?.plan?.stages.find((s) => s.id === stageId);
  if (!stage) {
    navigate('#/stages');
    return;
  }
  const note = session.notes[stage.id] || {};

  main.innerHTML = '';
  const page = el(`
    <div>
      <div class="page-head">
        <h1>📖 ${esc(stage.name)} ${stageStatusChip(stage.status)}
          <span class="page-actions">
            ${session.plan.stages.length > 1 ? `<select class="stage-switch" id="stage-switch" title="切换学习阶段">${session.plan.stages.map((s, i) => `<option value="${esc(s.id)}" ${s.id === stage.id ? 'selected' : ''}>${i + 1}. ${esc(s.name)}（${avgMastery(s)}%）</option>`).join('')}</select>` : ''}
            <a class="btn btn-outline btn-sm" href="#/stages">← 返回路径</a>
          </span>
        </h1>
        <p class="page-sub">${esc(stage.goal || '')} ${stage.start ? `· ${stage.start} ~ ${stage.end}（${stage.weeks} 周）` : ''}</p>
      </div>

      <div class="cols learn-layout">
        <!-- 左主栏：学习笔记 -->
        <div class="card">
          <h3>📝 学习笔记
            <span class="chip chip-blue">Markdown · 所见即所得</span>
            <span style="color:var(--ink-3);font-size:12px;font-weight:400;margin-left:auto;">${note.updatedAt ? `上次保存 ${fmtDate(note.updatedAt)}` : '支持标题 / 列表 / 代码块 / 表格 / 引用等语法'}</span>
          </h3>
          <div id="note-editor" class="note-editor ${getTheme() === 'dark' ? 'toastui-editor-dark' : ''}" role="region" aria-label="学习笔记编辑器"></div>
          <div class="note-meta-bar">
            <button class="btn btn-outline btn-sm" id="btn-save">💾 保存笔记</button>
            <button class="btn btn-primary btn-sm" id="btn-organize">🐾 看山帮你整理笔记</button>
            <button class="btn btn-ghost btn-sm" id="btn-gaps">🕳️ 检测知识缺口</button>
            <span class="toolbar-sep"></span>
            <button class="btn btn-outline btn-sm" id="btn-import-pdf">📥 导入 PDF</button>
            <button class="btn btn-outline btn-sm" id="btn-export-pdf">📤 导出笔记 PDF</button>
          </div>
          <div class="note-hint">💡 富文本与 Markdown 两种模式可随时切换（右上角）；存储时服务端会自动消毒 HTML，防注入防 XSS</div>
          <div id="organized-slot" style="margin-top:16px;">
            ${note.organized ? `<h3>📋 看山的整理结果</h3><div class="md-body">${md(note.organized)}</div>` : ''}
          </div>
        </div>

        <!-- 右侧栏：知识点 / 知乎资源 / 缺口 / 测验 -->
        <aside class="cols-side">
          <div class="card">
            <h3>🧩 本阶段知识点</h3>
            ${stage.topics
              .map(
                (t) => `
              <div class="topic-row">
                <span class="topic-name">${esc(t.name)}</span>
                ${t.why ? `<span class="topic-why">${esc(t.why)}</span>` : ''}
                <span class="topic-hours">${t.hours}h</span>
                ${masteryBar(t)}
              </div>`
              )
              .join('')}
            ${stageResourcesHtml(stage.resources)}
            ${stage.milestone ? `<div class="stage-milestone">🏁 里程碑：${esc(stage.milestone)}</div>` : ''}
          </div>

          <div class="card">
            <h3>🕳️ 知识缺口</h3>
            <div id="gaps-slot">
              ${note.gaps ? renderGaps(note.gaps) : '<div class="chart-empty" style="padding:30px 0;">写下学习笔记后，点击「检测知识缺口」，AI 会对照路径知识点找出你的理解盲区</div>'}
            </div>
          </div>

          <div class="card">
            <h3>🔍 知乎相关讨论
              <span id="zhihu-cache-hint" style="color:var(--ink-3);font-size:12px;font-weight:400;margin-left:auto;"></span>
            </h3>
            <div id="zhihu-slot" role="status"><div class="zhihu-status">正在从知乎检索本阶段的实测经验与权威资料…</div></div>
          </div>

          <div class="card" style="text-align:center;">
            <p style="color:var(--ink-2);font-size:13px;margin-bottom:12px;">学完这个阶段了？来检验一下掌握程度吧</p>
            <a class="btn btn-primary" href="#/quiz/${stage.id}">✏️ 开始阶段测验</a>
          </div>
        </aside>
      </div>
    </div>`);

  // 打开阶段即标记为学习中
  api.openStage(stage.id).catch(() => {});

  // 阶段切换：切走前静默保存当前笔记，避免丢内容
  const stageSwitch = page.querySelector('#stage-switch');
  if (stageSwitch) {
    stageSwitch.addEventListener('change', async (e) => {
      const target = e.currentTarget.value;
      if (!target || target === stage.id) return;
      try {
        await api.saveNotes(stage.id, getMarkdown());
      } catch {
        /* 保存失败不阻塞切换 */
      }
      navigate(`#/learn/${target}`);
    });
  }

  // ---- 知乎相关讨论（开放平台搜索：知乎实测经验 + 全网权威资料） ----
  loadZhihuResources();

  async function loadZhihuResources() {
    const slot = page.querySelector('#zhihu-slot');
    const hint = page.querySelector('#zhihu-cache-hint');
    try {
      const out = await api.zhihuRelated(stage.id);
      if (hint && out.cachedAt > 0) {
        hint.textContent = `缓存于 ${fmtCacheAge(out.cachedAt)}前 · 来自知乎开放平台`;
      }
      slot.innerHTML = zhihuResourcesHtml(out);
    } catch {
      slot.innerHTML = '<div class="zhihu-status">知乎资源检索暂不可用，请稍后重试（不影响本阶段学习）</div>';
    }
  }

  function fmtCacheAge(ms) {
    const h = Math.floor(ms / 3600000);
    if (h >= 1) return `${h} 小时`;
    return `${Math.max(1, Math.floor(ms / 60000))} 分钟`;
  }

  // ---- Toast UI Markdown 编辑器（WYSIWYG ↔ Markdown 双模式） ----
  const editor = new toastui.Editor({
    el: page.querySelector('#note-editor'),
    height: '440px',
    initialEditType: 'wysiwyg',
    initialValue: note.raw || '',
    previewHighlight: false,
    usageStatistics: false,
    hideModeSwitch: false,
    language: 'zh-CN'
  });
  const getMarkdown = () => {
    try {
      return editor.getMarkdown();
    } catch {
      return '';
    }
  };

  // 编辑器模式切换按钮显示中文（Markdown / 富文本）
  const fixModeLabels = () => {
    page.querySelectorAll('.toastui-editor-mode-switch button').forEach((b) => {
      const m = (b.dataset.mode || b.textContent || '').toLowerCase();
      if (m.includes('markdown')) b.textContent = 'Markdown';
      else if (m.includes('wysiwyg')) b.textContent = '富文本';
    });
  };
  fixModeLabels();
  setTimeout(fixModeLabels, 400);
  setTimeout(fixModeLabels, 1200);

  // 自动保存：内容变化 1.5 秒后静默保存，不打断输入
  const autoSaveHint = () => {
    const hint = page.querySelector('.note-hint');
    if (hint) hint.textContent = `✅ 已自动保存 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
  };
  const autoSave = debounce(async () => {
    try {
      await api.saveNotes(stage.id, getMarkdown());
      autoSaveHint();
    } catch {
      /* 静默失败，手动保存仍可用 */
    }
  }, 1500);
  editor.on('change', autoSave);

  page.querySelector('#btn-save').addEventListener('click', () => saveNotes());

  page.querySelector('#btn-export-pdf').addEventListener('click', () => openExportModal(session));
  page.querySelector('#btn-import-pdf').addEventListener('click', () => importPDFFlow(stage, getMarkdown, (newRaw) => editor.setMarkdown(newRaw)));
  // Ctrl/Cmd + S 快捷保存
  page.querySelector('#note-editor').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveNotes();
    }
  });

  async function saveNotes(silent = false) {
    try {
      await api.saveNotes(stage.id, getMarkdown());
      if (!silent) toast('笔记已保存', 'ok');
      return true;
    } catch (err) {
      toast(err.message, 'err');
      return false;
    }
  }

  page.querySelector('#btn-organize').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!getMarkdown().trim()) {
      toast('请先写点笔记', 'err');
      return;
    }
    btn.disabled = true;
    showOverlay('看山正在整理笔记…', '归类要点、纠正错误、补充解释');
    try {
      await api.saveNotes(stage.id, getMarkdown());
      const out = await api.organizeNotes(stage.id);
      page.querySelector('#organized-slot').innerHTML = `
        <h3>📋 看山的整理结果</h3>
        <div class="md-body">${md(out.organized)}</div>`;
      toast('笔记整理完成', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      hideOverlay();
      btn.disabled = false;
    }
  });

  page.querySelector('#btn-gaps').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    showOverlay('看山正在检测知识缺口…', '对照路径知识点分析你的笔记');
    try {
      const raw = getMarkdown();
      if (raw.trim()) await api.saveNotes(stage.id, raw);
      const out = await api.detectGaps(stage.id);
      page.querySelector('#gaps-slot').innerHTML = renderGaps(out.gaps);
      toast('缺口检测完成', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      hideOverlay();
      btn.disabled = false;
    }
  });

  function renderGaps(g) {
    if (!g.gaps || g.gaps.length === 0) {
      return `<div class="chip chip-green" style="margin-bottom:8px;">✅ 未发现明显缺口</div>${g.summary ? `<p style="color:var(--ink-2);font-size:13px;">${esc(g.summary)}</p>` : ''}`;
    }
    return `
      ${g.summary ? `<p style="color:var(--ink-2);font-size:13px;margin-bottom:4px;">${esc(g.summary)}</p>` : ''}
      ${g.gaps
        .map(
          (gap) => `
        <div class="gap-item sev-${esc(gap.severity)}">
          <b>【${esc(gap.severity)}】${esc(gap.topic)}</b> ${esc(gap.desc)}
          <div style="margin-top:4px;color:var(--ink-2);">💡 ${esc(gap.suggestion)}</div>
        </div>`
        )
        .join('')}`;
  }

  main.appendChild(page);
}
