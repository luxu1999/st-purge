/**
 * Live Prompt Injection Inspector Modal:
 * Allows users to click and inspect EVERY prompt layer/segment/anchor injected by st-purge,
 * view the step-by-step scope decision chain, toggle raw vs macro-expanded preview, and copy text.
 */

import { POSITION_LABELS, ROLE_LABELS } from './defaults.js';

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function copyTextSafe(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return true;
  } catch {
    return false;
  }
}

export function buildInspectorElement(report) {
  const root = document.createElement('div');
  root.className = 'st-purge-inspector';

  let showExpanded = true;

  const render = () => {
    const activeEntries = report.entries.filter((e) => e.active);
    const skippedEntries = report.entries.filter((e) => !e.active);
    const profile = report.modelProfile;

    const chainHtml = report.scope.steps
      .map(
        (s) =>
          `<div class="st-purge-chain-step ${s.ok ? 'is-ok' : 'is-no'}">
            <span class="st-purge-badge ${s.ok ? 'badge-pass' : 'badge-fail'}">${s.ok ? '✓' : '✕'}</span>
            <strong>${escHtml(s.step)}</strong>
            <span>${escHtml(s.detail)}</span>
          </div>`,
      )
      .join('');

    const activeHtml =
      activeEntries.length === 0
        ? `<div class="st-purge-empty">当前没有处于生效状态的注入层（原因：${escHtml(
            report.scope.allowed ? '所有已启用层内容为空' : report.scope.reason,
          )}）。</div>`
        : activeEntries
            .map((e, idx) => {
              const displayBody = showExpanded ? e.expandedText : e.rawText;
              const posLabel = POSITION_LABELS[e.position] || `pos=${e.position}`;
              const roleLabel = ROLE_LABELS[e.role] || `role=${e.role}`;
              const depthText = e.position === 1 ? ` @D${e.depth}` : '';
              return `<div class="st-purge-inspect-card is-active">
                <div class="st-purge-inspect-card-head">
                  <div class="st-purge-inspect-title">
                    <span class="st-purge-badge badge-pass">生效中</span>
                    <strong>${escHtml(e.title)}</strong>
                    <code class="st-purge-slot-key">${escHtml(e.slotKey)}</code>
                  </div>
                  <div class="st-purge-inspect-meta">
                    <span class="st-purge-chip">${escHtml(roleLabel)}</span>
                    <span class="st-purge-chip">${escHtml(posLabel)}${escHtml(depthText)}</span>
                    <span class="st-purge-chip">${e.chars} 字 · ~${e.tokens} tok</span>
                    <button type="button" class="menu_button st-purge-copy-one" data-idx="${idx}">复制本段</button>
                  </div>
                </div>
                <pre class="st-purge-inspect-pre">${escHtml(displayBody)}</pre>
              </div>`;
            })
            .join('');

    const skippedHtml =
      skippedEntries.length === 0
        ? ''
        : `<details class="st-purge-skipped-box">
            <summary>未生效 / 已跳过的层与分段（${skippedEntries.length} 项）</summary>
            <div class="st-purge-skipped-list">
              ${skippedEntries
                .map(
                  (e) => `<div class="st-purge-skipped-row">
                    <strong>${escHtml(e.title)}</strong>
                    <span class="st-purge-muted">${escHtml(e.skipReason || '未启用')}</span>
                  </div>`,
                )
                .join('')}
            </div>
          </details>`;

    root.innerHTML = `
      <div class="st-purge-inspect-header">
        <div>
          <h3 class="st-purge-modal-title">Purge · 实际注入提示词检查器</h3>
          <div class="st-purge-muted">
            当前预设：<strong>${escHtml(report.presetName || '（未选择命名预设）')}</strong> ·
            当前会话：<code>${escHtml(report.chatId || '（未进入聊天）')}</code> ·
            模型：<strong>${escHtml(profile?.modelId || '（未读取到模型名）')}</strong> ·
            适配层：<strong>${escHtml(profile?.label || '通用基线')}${profile?.active ? '（已注入）' : '（未注入）'}</strong> ·
            激活 <strong>${report.activeCount}</strong> 项（共 ${report.totalChars} 字 / ~${report.totalTokens} tokens）
          </div>
        </div>
        <div class="st-purge-inspect-toolbar">
          <button type="button" class="menu_button st-purge-toggle-macro">
            ${showExpanded ? '当前：宏展开后预览（切原文）' : '当前：原始模板（切宏展开）'}
          </button>
          <button type="button" class="menu_button st-purge-copy-all" ${activeEntries.length === 0 ? 'disabled' : ''}>
            复制全部注入文本
          </button>
        </div>
      </div>

      <div class="st-purge-section-label">1. 实时策略判定链</div>
      <div class="st-purge-chain">${chainHtml}</div>

      <div class="st-purge-section-label">2. 已注入给 AI 的提示词内容（${activeEntries.length} 项生效）</div>
      <div class="st-purge-inspect-list">${activeHtml}</div>

      ${skippedHtml}
    `;

    root.querySelector('.st-purge-toggle-macro')?.addEventListener('click', () => {
      showExpanded = !showExpanded;
      render();
    });

    root.querySelector('.st-purge-copy-all')?.addEventListener('click', async () => {
      const combined = activeEntries
        .map((e) => {
          const posLabel = POSITION_LABELS[e.position] || `pos=${e.position}`;
          const roleLabel = ROLE_LABELS[e.role] || `role=${e.role}`;
          const body = showExpanded ? e.expandedText : e.rawText;
          return `### [${e.title}] (${roleLabel} | ${posLabel}${e.position === 1 ? ` @D${e.depth}` : ''})\n${body}`;
        })
        .join('\n\n---\n\n');
      const ok = await copyTextSafe(combined);
      if (ok && window.toastr?.success) {
        window.toastr.success(`已复制全部 ${activeEntries.length} 项注入提示词`);
      }
    });

    root.querySelectorAll('.st-purge-copy-one').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.getAttribute('data-idx'));
        const item = activeEntries[idx];
        if (!item) return;
        const ok = await copyTextSafe(showExpanded ? item.expandedText : item.rawText);
        if (ok && window.toastr?.success) {
          window.toastr.success(`已复制「${item.title}」`);
        }
      });
    });
  };

  render();
  return root;
}

export async function openPromptInspectorModal(report, ctx) {
  const contentEl = buildInspectorElement(report);
  if (typeof ctx?.callGenericPopup === 'function') {
    await ctx.callGenericPopup(contentEl, 1, '', {
      wide: true,
      wider: true,
      large: true,
      leftAlign: true,
      allowVerticalScrolling: true,
      okButton: '关闭',
      cancelButton: false,
    });
    return;
  }

  // Fallback native `<dialog>` when popup helper is absent
  const dlg = document.createElement('dialog');
  dlg.className = 'popup wide_dialogue_popup wider_dialogue_popup left_aligned_dialogue_popup';
  const body = document.createElement('div');
  body.className = 'popup-body';
  const content = document.createElement('div');
  content.className = 'popup-content';
  content.appendChild(contentEl);
  const controls = document.createElement('div');
  controls.className = 'popup-controls';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'menu_button popup-button-ok';
  closeBtn.textContent = '关闭';
  closeBtn.addEventListener('click', () => {
    dlg.close();
    dlg.remove();
  });
  controls.appendChild(closeBtn);
  body.appendChild(content);
  body.appendChild(controls);
  dlg.appendChild(body);
  document.body.appendChild(dlg);
  dlg.showModal();
}
