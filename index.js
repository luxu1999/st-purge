/**
 * st-purge — SillyTavern Extension Entrypoint
 *
 * Features:
 *   1. Granular 4-Layer Prompt Injection (Override / Main / Boost / Protocol) + Custom Prompt Segments
 *      with Master Switch, Preset Scope (All / Allowlist / Exclude), and Session Exclusion.
 *   2. One-Click Live Prompt Injection Inspector (panel button + #extensionsMenu + /purge-inspect).
 *   3. Continue & Retry Guard (auto-continue on unclosed tags/truncation, auto-retry on empty/error).
 *   4. Compaction Guard (live context utilization bar + protective pinned anchor).
 *   5. Configuration Snapshots, JSON Backup/Restore & Safe One-Click Rollback.
 *   6. Layer-by-Layer Host & Runtime Diagnostics Self-Check.
 *
 * Pure ES Module, zero external runtime dependencies — compatible with both official SillyTavern
 * and Rust-SillyTavern (Windows .exe & Android .apk).
 */

import {
  SETTINGS_KEY,
  SCHEMA_VERSION,
  BUILTIN_SCOPED_RULES_ID,
  CORE_LAYER_KEYS,
  PROMPT_POSITION,
  PROMPT_ROLE,
  POSITION_LABELS,
  ROLE_LABELS,
  DEFAULT_TEXT_GAME_PROMPTS,
  DEFAULT_REFUSAL_PATTERNS,
  createBuiltinScopedRulesSegment,
  normalizeSettings,
  estimateTokens,
} from './src/defaults.js';
import { PurgeInjector } from './src/injector.js';
import { ContinueRetryGuard } from './src/guard.js';
import { rewriteRefusedReply, getActiveMessageText } from './src/refusal-rewrite.js';
import { openPromptInspectorModal } from './src/inspector.js';
import {
  createSnapshot,
  rollbackToSnapshot,
  exportSettingsBundle,
  importSettingsBundle,
} from './src/snapshots.js';
import { runSelfCheck, formatDiagnosticText } from './src/diagnostics.js';

const ROOT_ID = 'st_purge_settings';
const MENU_INSPECT_ID = 'st_purge_menu_inspect';
const MENU_OPEN_ID = 'st_purge_menu_open';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getContextSafe() {
  try {
    return window.SillyTavern?.getContext?.() || null;
  } catch {
    return null;
  }
}

function getPresetManagerSafe(ctx) {
  try {
    if (typeof ctx?.getPresetManager === 'function') return ctx.getPresetManager('openai');
    if (typeof window.__RST_ST_SHIM__?.getPresetManager === 'function') {
      return window.__RST_ST_SHIM__.getPresetManager('openai');
    }
  } catch {
    // ignore
  }
  return null;
}

function getSelectedPresetName(ctx) {
  const pm = getPresetManagerSafe(ctx);
  try {
    const name = pm?.getSelectedPresetName?.();
    if (typeof name === 'string' && name.trim()) return name.trim();
  } catch {
    // ignore
  }
  return '';
}

function getAllPresetNames(ctx) {
  const pm = getPresetManagerSafe(ctx);
  try {
    const arr = pm?.getAllPresets?.();
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    const listObj = pm?.getPresetList?.();
    if (listObj && Array.isArray(listObj.presets)) {
      return listObj.presets.map((p) => (typeof p === 'string' ? p : p?.name)).filter(Boolean);
    }
  } catch {
    // ignore
  }
  return [];
}

async function triggerHostGenerate(mode, ctx) {
  if (typeof ctx?.Generate === 'function') {
    return ctx.Generate(mode);
  }
  if (typeof window.__RST_ST_SHIM__?.Generate === 'function') {
    return window.__RST_ST_SHIM__.Generate(mode);
  }
  if (typeof ctx?.executeSlashCommands === 'function') {
    return ctx.executeSlashCommands(mode === 'continue' ? '/continue' : '/regenerate');
  }
  throw new Error('当前宿主未暴露 Generate 接口');
}

function notify(level, msg) {
  const t = window.toastr;
  if (t && typeof t[level] === 'function') {
    t[level](msg, 'Purge');
  } else {
    console.info(`[st-purge][${level}] ${msg}`);
  }
}

class PurgeExtensionApp {
  constructor() {
    this.injector = new PurgeInjector();
    this.guard = new ContinueRetryGuard();
    this.activeTab = 'injection';
    this.lastDiag = null;
    this.rootEl = null;
    this.bodyEl = null;
    this.settings = null;
    this.initialized = false;
  }

  getSettings() {
    const ctx = getContextSafe();
    const bag = ctx?.extensionSettings || window.__RST_ST_SHIM__?.extension_settings;
    if (bag && typeof bag === 'object') {
      if (!bag[SETTINGS_KEY]) {
        bag[SETTINGS_KEY] = normalizeSettings(null);
        this._needsInitialPersist = true;
      } else if (!this.settings) {
        const prevSchema = Number(bag[SETTINGS_KEY]?.schemaVersion) || 1;
        bag[SETTINGS_KEY] = normalizeSettings(bag[SETTINGS_KEY]);
        if (prevSchema < SCHEMA_VERSION) {
          this._needsInitialPersist = true;
        }
      }
      this.settings = bag[SETTINGS_KEY];
      return this.settings;
    }
    if (!this.settings) {
      this.settings = normalizeSettings(null);
    }
    return this.settings;
  }

  saveSettings() {
    const ctx = getContextSafe();
    const bag = ctx?.extensionSettings || window.__RST_ST_SHIM__?.extension_settings;
    if (bag && this.settings) {
      bag[SETTINGS_KEY] = this.settings;
    }
    try {
      ctx?.saveSettingsDebounced?.();
    } catch {
      // ignore
    }
  }

  syncInjection() {
    const ctx = getContextSafe();
    const settings = this.getSettings();
    const presetName = getSelectedPresetName(ctx);
    const report = this.injector.sync(settings, ctx, presetName);
    this.updateHeaderSummary();
    return report;
  }

  async openInspector() {
    const ctx = getContextSafe();
    const report = this.syncInjection();
    await openPromptInspectorModal(report, ctx);
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    this.getSettings();
    if (this._needsInitialPersist) {
      this._needsInitialPersist = false;
      this.saveSettings();
    }
    this.guard.onLogChange = () => {
      if (this.activeTab === 'guard') this.renderBody();
    };
    this.guard.onStateChange = () => {
      this.updateHeaderSummary();
      if (this.activeTab === 'guard') this.renderBody();
    };

    this.mountSettingsDrawer();
    this.mountExtensionsMenuShortcuts();
    this.bindHostEvents();
    this.registerSlashCommands();
    this.syncInjection();
  }

  bindHostEvents() {
    const ctx = getContextSafe();
    const es = ctx?.eventSource;
    const ev = ctx?.eventTypes || {};
    if (!es || typeof es.on !== 'function') return;

    const refresh = () => {
      this.syncInjection();
      if (this.bodyEl) this.renderBody();
    };

    for (const evtName of [
      ev.APP_READY || 'app_ready',
      ev.SETTINGS_LOADED || 'settings_loaded',
      ev.CHAT_LOADED || 'chatLoaded',
      ev.OAI_PRESET_CHANGED_AFTER || 'oai_preset_changed_after',
      ev.PRESET_CHANGED || 'preset_changed',
      ev.MESSAGE_SENT || 'message_sent',
      ev.MESSAGE_EDITED || 'message_edited',
      ev.MESSAGE_DELETED || 'message_deleted',
      ev.MESSAGE_SWIPED || 'message_swiped',
    ]) {
      es.on(evtName, refresh);
    }

    es.on(ev.CHAT_CHANGED || 'chat_id_changed', () => {
      this.guard.onChatChanged();
      refresh();
    });

    es.on(ev.GENERATION_STARTED || 'generation_started', (mode) => {
      this.syncInjection();
      this.guard.onGenerationStarted(mode);
    });

    es.on(ev.GENERATION_STOPPED || 'generation_stopped', () => {
      this.guard.onGenerationStopped();
    });

    es.on(ev.GENERATION_ENDED || 'generation_ended', () => {
      const liveCtx = getContextSafe();
      const report = this.syncInjection();
      this.guard.handleGenerationCompleted({
        settings: this.getSettings(),
        scopeAllowed: report.scope.allowed,
        ctx: liveCtx,
        triggerGenerate: (mode) => triggerHostGenerate(mode, liveCtx),
        triggerRewrite: (payload) => this.runRefusalRewrite(payload),
      });
      if (this.activeTab === 'compaction' || this.activeTab === 'guard') {
        this.renderBody();
      }
    });
  }

  /**
   * Safely commits rewritten (or restored) text into the host chat message and persists via `saveChat()`.
   */
  async applyRewrittenTextToHost({
    chatId,
    floorIndex,
    swipeId,
    expectedOriginalText = null,
    newText,
  }) {
    const liveCtx = getContextSafe();
    if (!liveCtx || !Array.isArray(liveCtx.chat)) {
      throw new Error('无法读取当前宿主聊天上下文');
    }
    if (chatId && liveCtx.chatId && String(liveCtx.chatId) !== String(chatId)) {
      throw new Error('聊天已切换，已取消写回以避免覆盖错误会话');
    }
    const target = liveCtx.chat[floorIndex];
    if (!target || target.is_user) {
      throw new Error(`目标楼层 #${floorIndex} 不存在或不是 AI 回复`);
    }
    const currentSwipeId = Number.isInteger(Number(target.swipe_id)) ? Number(target.swipe_id) : 0;
    if (typeof swipeId === 'number' && currentSwipeId !== swipeId) {
      throw new Error(`目标楼层 #${floorIndex} 已切换 Swipe，已取消写回`);
    }
    if (typeof expectedOriginalText === 'string') {
      const liveText = getActiveMessageText(target);
      if (liveText !== expectedOriginalText) {
        throw new Error(`目标楼层 #${floorIndex} 已被手动修改，已取消写回`);
      }
    }

    target.mes = newText;
    if (Array.isArray(target.swipes)) {
      const sid = typeof swipeId === 'number' ? swipeId : currentSwipeId;
      if (sid >= 0 && sid < target.swipes.length) {
        target.swipes[sid] = newText;
      }
    }

    // Call saveChat() immediately on this exact `liveCtx` before calling getContextSafe() again
    if (typeof liveCtx.saveChat === 'function') {
      await liveCtx.saveChat();
    }
    if (typeof liveCtx.updateMessageBlock === 'function') {
      try {
        liveCtx.updateMessageBlock(floorIndex, target);
      } catch {
        // ignore host UI hook error
      }
    }
    try {
      const evName = liveCtx?.eventTypes?.MESSAGE_UPDATED || 'message_updated';
      liveCtx?.eventSource?.emit?.(evName, floorIndex);
    } catch {
      // ignore
    }
  }

  /**
   * Invoked by `ContinueRetryGuard` (or manually) to rewrite a refused reply using host `generateRaw`.
   */
  async runRefusalRewrite({ chatId, floorIndex, swipeId, originalText, reason, isCancelled }) {
    const liveCtx = getContextSafe();
    if (!liveCtx || !Array.isArray(liveCtx.chat)) {
      return { ok: false, reason: '无法读取当前聊天上下文' };
    }
    notify('info', `检测到拒答（第 #${floorIndex} 楼），正在调用宿主模型立即重写正文…`);

    const res = await rewriteRefusedReply({
      settings: this.getSettings(),
      ctx: liveCtx,
      chat: liveCtx.chat,
      targetFloorIndex: floorIndex,
      refusalReason: reason,
    });

    if (typeof isCancelled === 'function' && isCancelled()) {
      return { ok: false, cancelled: true, reason: '重写已取消' };
    }

    if (!res.ok) {
      notify('warning', `拒答重写未生效：${res.reason}`);
      return res;
    }

    await this.applyRewrittenTextToHost({
      chatId,
      floorIndex,
      swipeId,
      expectedOriginalText: originalText,
      newText: res.text,
    });

    notify(
      'success',
      `✨ 第 #${floorIndex} 楼已由模型立即重写正文（${res.charCount} 字 · ${(res.elapsedMs / 1000).toFixed(1)}s，护盾面板可一键还原）`,
    );
    return res;
  }

  async handleManualRewriteLatest() {
    const ctx = getContextSafe();
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const lastIdx = chat.length - 1;
    if (lastIdx <= 0) {
      notify('warning', '当前聊天没有可重写的 AI 回复（开场白不支持重写）。');
      return null;
    }
    const lastMsg = chat[lastIdx];
    if (!lastMsg || lastMsg.is_user) {
      notify('warning', '最新一条消息不是 AI 回复，无法执行正文重写。');
      return null;
    }
    const swipeId = Number.isInteger(Number(lastMsg.swipe_id)) ? Number(lastMsg.swipe_id) : 0;
    const originalText = getActiveMessageText(lastMsg);
    return this.guard.executeRefusalRewrite({
      chatId: ctx?.chatId || '',
      floorIndex: lastIdx,
      swipeId,
      originalText,
      reason: '用户手动触发模型重写正文',
      triggerRewrite: (payload) => this.runRefusalRewrite(payload),
      isManual: true,
    });
  }

  async handleUndoLastRewrite() {
    const rec = this.guard.lastRewriteRecord;
    if (!rec) {
      notify('info', '当前没有可还原的重写记录。');
      return false;
    }
    try {
      await this.applyRewrittenTextToHost({
        chatId: rec.chatId,
        floorIndex: rec.floorIndex,
        swipeId: rec.swipeId,
        expectedOriginalText: null,
        newText: rec.originalText,
      });
      this.guard.addLog('info', '已还原原文', `第 #${rec.floorIndex} 楼已恢复为重写前内容`);
      this.guard.lastRewriteRecord = null;
      this.guard.notifyState();
      notify('success', `已将第 #${rec.floorIndex} 楼还原为重写前原文。`);
      return true;
    } catch (err) {
      notify('error', `还原失败：${err?.message || String(err)}`);
      return false;
    }
  }

  registerSlashCommands() {
    const ctx = getContextSafe();
    const reg = ctx?.registerSlashCommand;
    if (typeof reg !== 'function') return;

    reg('purge-inspect', async () => {
      await this.openInspector();
      return '已打开 Purge 注入提示词检查器';
    });

    reg('purge-status', () => {
      const r = this.syncInjection();
      const text = r.scope.allowed
        ? `Purge 生效中：${r.activeCount} 项注入（~${r.totalTokens} tokens），当前预设：${r.presetName || '无'}`
        : `Purge 未注入：${r.scope.reason}`;
      notify('info', text);
      return text;
    });

    reg('purge-toggle', () => {
      const s = this.getSettings();
      s.enabled = !s.enabled;
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
      const msg = s.enabled ? 'Purge 提示词注入已开启' : 'Purge 提示词注入已关闭';
      notify('info', msg);
      return msg;
    });

    reg('purge-snapshot', async (_args, value) => {
      const s = this.getSettings();
      const { entry } = await createSnapshot(s, value || '斜杠命令手动快照', 'manual');
      this.saveSettings();
      if (this.activeTab === 'snapshots') this.renderBody();
      const msg = `已创建配置快照 #${entry.hash}（${entry.note}）`;
      notify('success', msg);
      return msg;
    });

    reg('purge-rewrite', async () => {
      const res = await this.handleManualRewriteLatest();
      return res?.ok ? `已由宿主模型重写最新回复（${res.charCount} 字）` : (res?.reason || '未执行重写');
    });
  }

  mountExtensionsMenuShortcuts() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;
    if (!document.getElementById(MENU_INSPECT_ID)) {
      const item = document.createElement('div');
      item.id = MENU_INSPECT_ID;
      item.className = 'list-group-item';
      item.innerHTML = `<i class="fa-solid fa-eye extensionsMenuExtensionButton"></i><span>Purge · 查看已注入提示词</span>`;
      item.addEventListener('click', () => {
        void this.openInspector();
      });
      menu.appendChild(item);
    }
    if (!document.getElementById(MENU_OPEN_ID)) {
      const item = document.createElement('div');
      item.id = MENU_OPEN_ID;
      item.className = 'list-group-item';
      item.innerHTML = `<i class="fa-solid fa-shield-halved extensionsMenuExtensionButton"></i><span>Purge · 运行诊断自检</span>`;
      item.addEventListener('click', () => {
        const ctx = getContextSafe();
        const diag = runSelfCheck({
          settings: this.getSettings(),
          ctx,
          injector: this.injector,
          guard: this.guard,
          presetName: getSelectedPresetName(ctx),
          availablePresets: getAllPresetNames(ctx),
        });
        this.lastDiag = diag;
        notify(
          diag.summary.fail > 0 ? 'error' : 'success',
          `自检完成：PASS ${diag.summary.pass} · WARN ${diag.summary.warn} · FAIL ${diag.summary.fail}`,
        );
      });
      menu.appendChild(item);
    }
  }

  mountSettingsDrawer() {
    const host =
      document.getElementById('extensions_settings2') ||
      document.getElementById('extensions_settings');
    if (!host) return;
    const existing = document.getElementById(ROOT_ID);
    if (existing) existing.remove();

    const wrapper = document.createElement('div');
    wrapper.id = ROOT_ID;
    wrapper.innerHTML = `
      <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
          <b>Purge · 提示词分层注入与会话护盾</b>
          <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
          <div class="st-purge-root">
            <div class="st-purge-topbar">
              <div class="st-purge-status-line" data-purge-status></div>
              <div class="st-purge-actions">
                <button type="button" class="menu_button" data-purge-inspect>
                  <i class="fa-solid fa-eye"></i> 查看已注入提示词
                </button>
                <button type="button" class="menu_button" data-purge-quick-snap>
                  <i class="fa-solid fa-camera"></i> 快照
                </button>
              </div>
            </div>
            <div class="st-purge-tabs" data-purge-tabs></div>
            <div data-purge-body></div>
          </div>
        </div>
      </div>
    `;

    host.appendChild(wrapper);
    this.rootEl = wrapper;
    this.bodyEl = wrapper.querySelector('[data-purge-body]');

    wrapper.querySelector('[data-purge-inspect]')?.addEventListener('click', () => {
      void this.openInspector();
    });
    wrapper.querySelector('[data-purge-quick-snap]')?.addEventListener('click', async () => {
      const s = this.getSettings();
      const { entry } = await createSnapshot(s, '快捷快照', 'manual');
      this.saveSettings();
      notify('success', `已保存快照 #${entry.hash}`);
      if (this.activeTab === 'snapshots') this.renderBody();
    });

    this.renderTabs();
    this.renderBody();
  }

  updateHeaderSummary() {
    const slot = this.rootEl?.querySelector('[data-purge-status]');
    if (!slot) return;
    const r = this.injector.lastReport;
    if (!r) {
      slot.innerHTML = `<span class="st-purge-badge badge-warn">初始化中</span>`;
      return;
    }
    const badge = !r.scope.allowed
      ? `<span class="st-purge-badge badge-warn">未注入</span>`
      : r.activeCount > 0
        ? `<span class="st-purge-badge badge-pass">生效中 · ${r.activeCount} 项</span>`
        : `<span class="st-purge-badge badge-warn">已开启 · 无正文</span>`;
    const compBadge = r.compaction?.shouldPin
      ? `<span class="st-purge-badge badge-pass">压缩保护激活</span>`
      : '';
    const rewriteBadge = this.guard.rewriteInFlight
      ? `<span class="st-purge-badge badge-warn">正在重写拒答…</span>`
      : '';
    const detail = r.scope.allowed
      ? `~${r.totalTokens} tokens · 预设：${esc(r.presetName || '默认')}`
      : esc(r.scope.reason);
    slot.innerHTML = `${badge}${compBadge}${rewriteBadge}<span class="st-purge-muted">${detail}</span>`;
  }

  renderTabs() {
    const bar = this.rootEl?.querySelector('[data-purge-tabs]');
    if (!bar) return;
    const tabs = [
      { id: 'injection', label: '分层注入与分段' },
      { id: 'guard', label: '断流续写与重试' },
      { id: 'compaction', label: '上下文压缩保护' },
      { id: 'snapshots', label: '快照与一键回滚' },
      { id: 'diagnostics', label: '诊断自检' },
    ];
    bar.innerHTML = tabs
      .map(
        (t) =>
          `<button type="button" class="st-purge-tab-btn ${this.activeTab === t.id ? 'is-active' : ''}" data-tab="${t.id}">${t.label}</button>`,
      )
      .join('');
    bar.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.getAttribute('data-tab') || 'injection';
        this.renderTabs();
        this.renderBody();
      });
    });
  }

  renderBody() {
    if (!this.bodyEl) return;
    this.updateHeaderSummary();
    switch (this.activeTab) {
      case 'injection':
        this.renderInjectionTab();
        break;
      case 'guard':
        this.renderGuardTab();
        break;
      case 'compaction':
        this.renderCompactionTab();
        break;
      case 'snapshots':
        this.renderSnapshotsTab();
        break;
      case 'diagnostics':
        this.renderDiagnosticsTab();
        break;
    }
  }

  async maybeAutoSnapshot(reason) {
    const s = this.getSettings();
    if (!s.autoSnapshot) return;
    await createSnapshot(s, reason, 'auto');
  }

  renderInjectionTab() {
    const ctx = getContextSafe();
    const s = this.getSettings();
    const currentChatId = ctx?.chatId ? String(ctx.chatId) : '';
    const currentPreset = getSelectedPresetName(ctx);
    const presets = [...new Set([...getAllPresetNames(ctx), ...s.includePresets, ...s.excludePresets])];
    const isCurrentChatExcluded = Boolean(currentChatId && s.excludeSessions.includes(currentChatId));

    const makePosOptions = (selected) =>
      [PROMPT_POSITION.BEFORE_PROMPT, PROMPT_POSITION.IN_PROMPT, PROMPT_POSITION.IN_CHAT]
        .map(
          (v) =>
            `<option value="${v}" ${Number(selected) === v ? 'selected' : ''}>${esc(POSITION_LABELS[v])}</option>`,
        )
        .join('');

    const makeRoleOptions = (selected) =>
      [PROMPT_ROLE.SYSTEM, PROMPT_ROLE.USER, PROMPT_ROLE.ASSISTANT]
        .map(
          (v) =>
            `<option value="${v}" ${Number(selected) === v ? 'selected' : ''}>${esc(ROLE_LABELS[v])}</option>`,
        )
        .join('');

    const presetListHtml =
      s.presetMode === 'all'
        ? `<div class="st-purge-muted">当前为「全部预设生效」模式（当前预设：<strong>${esc(currentPreset || '未选择')}</strong>）。</div>`
        : presets.length === 0
          ? `<div class="st-purge-muted">未检测到命名预设，请先在 AI 配置面板导入或选择预设后点击「刷新预设」。</div>`
          : `<div class="st-purge-preset-list">
              ${presets
                .map((name) => {
                  const arr = s.presetMode === 'allowlist' ? s.includePresets : s.excludePresets;
                  const checked = arr.includes(name);
                  return `<label class="st-purge-preset-item">
                    <input type="checkbox" data-preset-name="${esc(name)}" ${checked ? 'checked' : ''} />
                    <span>${esc(name)}${name === currentPreset ? ' (当前)' : ''}</span>
                  </label>`;
                })
                .join('')}
            </div>`;

    const excludedSessionsHtml =
      s.excludeSessions.length === 0
        ? `<span class="st-purge-muted">暂无被排除的会话</span>`
        : s.excludeSessions
            .map(
              (cid) =>
                `<span class="st-purge-chip"><code>${esc(cid.slice(0, 18))}</code> <button type="button" class="menu_button" data-unexclude-session="${esc(cid)}" style="min-height:20px;padding:0 5px;">移除</button></span>`,
            )
            .join('');

    const layerCardsHtml = CORE_LAYER_KEYS
      .map((key) => {
        const layer = s.layers[key];
        const tok = estimateTokens(layer.content);
        return `<div class="st-purge-card" data-layer-card="${key}">
          <div class="st-purge-card-head">
            <label class="checkbox_label">
              <input type="checkbox" data-layer-enabled="${key}" ${layer.enabled ? 'checked' : ''} />
              <strong>${esc(layer.title)}</strong>
            </label>
            <span class="st-purge-chip">${layer.content.length} 字 · ~${tok} tok</span>
          </div>
          <div class="st-purge-row">
            <label class="st-purge-field">
              <span class="st-purge-field-label">角色 (Role)</span>
              <select class="text_pole" data-layer-role="${key}">${makeRoleOptions(layer.role)}</select>
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">注入位置 (Position)</span>
              <select class="text_pole" data-layer-pos="${key}">${makePosOptions(layer.position)}</select>
            </label>
            <label class="st-purge-field" style="max-width:110px;">
              <span class="st-purge-field-label">深度 (@D)</span>
              <input type="number" min="0" max="999" class="text_pole" data-layer-depth="${key}" value="${layer.depth}" ${layer.position !== PROMPT_POSITION.IN_CHAT ? 'disabled' : ''} />
            </label>
          </div>
          <textarea class="st-purge-textarea" data-layer-content="${key}" placeholder="在此输入该层要注入的提示词（支持 {{char}} / {{user}} 宏，留空不注入）…">${esc(layer.content)}</textarea>
        </div>`;
      })
      .join('');

    const segmentsHtml =
      s.segments.length === 0
        ? `<div class="st-purge-empty">暂无自定义分段。点击右上角「+ 新增提示词分段」可拆分管理多条独立规则。</div>`
        : s.segments
            .map((seg, idx) => {
              const tok = estimateTokens(seg.content);
              return `<div class="st-purge-card" data-seg-idx="${idx}">
                <div class="st-purge-card-head">
                  <div class="st-purge-row" style="flex:1;">
                    <input type="checkbox" data-seg-enabled="${idx}" ${seg.enabled ? 'checked' : ''} />
                    <input type="text" class="text_pole" data-seg-name="${idx}" value="${esc(seg.name)}" style="max-width:220px;" />
                    <span class="st-purge-chip">${seg.content.length} 字 · ~${tok} tok</span>
                  </div>
                  <div class="st-purge-row">
                    <button type="button" class="menu_button" data-seg-up="${idx}" ${idx === 0 ? 'disabled' : ''}>上移</button>
                    <button type="button" class="menu_button" data-seg-down="${idx}" ${idx === s.segments.length - 1 ? 'disabled' : ''}>下移</button>
                    <button type="button" class="menu_button redWarningBG" data-seg-del="${idx}">删除</button>
                  </div>
                </div>
                <div class="st-purge-row">
                  <label class="st-purge-field">
                    <span class="st-purge-field-label">角色</span>
                    <select class="text_pole" data-seg-role="${idx}">${makeRoleOptions(seg.role)}</select>
                  </label>
                  <label class="st-purge-field">
                    <span class="st-purge-field-label">位置</span>
                    <select class="text_pole" data-seg-pos="${idx}">${makePosOptions(seg.position)}</select>
                  </label>
                  <label class="st-purge-field" style="max-width:110px;">
                    <span class="st-purge-field-label">深度 (@D)</span>
                    <input type="number" min="0" max="999" class="text_pole" data-seg-depth="${idx}" value="${seg.depth}" ${seg.position !== PROMPT_POSITION.IN_CHAT ? 'disabled' : ''} />
                  </label>
                </div>
                <textarea class="st-purge-textarea" data-seg-content="${idx}" placeholder="输入该自定义分段的提示词正文…">${esc(seg.content)}</textarea>
              </div>`;
            })
            .join('');

    this.bodyEl.innerHTML = `
      <div class="st-purge-root">
        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_enabled" ${s.enabled ? 'checked' : ''} />
              <strong>启用 Purge 提示词注入总开关</strong>
            </label>
            <div class="st-purge-row">
              <button type="button" class="menu_button" id="st_purge_refresh_presets">刷新预设列表</button>
              <button type="button" class="menu_button" id="st_purge_restore_defaults">恢复内置文字游戏默认提示词</button>
              <button type="button" class="menu_button" id="st_purge_toggle_cur_session" ${!currentChatId ? 'disabled' : ''}>
                ${isCurrentChatExcluded ? '恢复当前会话注入' : '排除当前会话'}
              </button>
            </div>
          </div>

          <div class="st-purge-row">
            <label class="st-purge-field" style="max-width:240px;">
              <span class="st-purge-field-label">预设作用范围</span>
              <select class="text_pole" id="st_purge_preset_mode">
                <option value="all" ${s.presetMode === 'all' ? 'selected' : ''}>全部预设生效 (all)</option>
                <option value="allowlist" ${s.presetMode === 'allowlist' ? 'selected' : ''}>仅白名单预设生效 (allowlist)</option>
                <option value="exclude" ${s.presetMode === 'exclude' ? 'selected' : ''}>排除指定预设 (exclude)</option>
              </select>
            </label>
            <div class="st-purge-field">
              <span class="st-purge-field-label">当前会话状态</span>
              <div class="st-purge-muted">${currentChatId ? `ID: <code>${esc(currentChatId)}</code>（${isCurrentChatExcluded ? '已排除' : '正常参与'}）` : '尚未进入聊天窗口'}</div>
            </div>
          </div>

          ${presetListHtml}

          <div class="st-purge-row">
            <span class="st-purge-field-label">已排除会话：</span>
            ${excludedSessionsHtml}
          </div>
        </div>

        ${layerCardsHtml}

        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <strong>提示词分段管理（自定义有序分段 · ${s.segments.length} 项）</strong>
            <button type="button" class="menu_button" id="st_purge_add_seg">+ 新增提示词分段</button>
          </div>
          ${segmentsHtml}
        </div>
      </div>
    `;

    // Bind scope controls
    this.bodyEl.querySelector('#st_purge_enabled')?.addEventListener('change', (ev) => {
      s.enabled = ev.target.checked;
      this.saveSettings();
      this.syncInjection();
    });

    this.bodyEl.querySelector('#st_purge_preset_mode')?.addEventListener('change', async (ev) => {
      await this.maybeAutoSnapshot('切换预设范围模式前自动快照');
      s.presetMode = ev.target.value;
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
    });

    this.bodyEl.querySelector('#st_purge_refresh_presets')?.addEventListener('click', () => {
      this.syncInjection();
      this.renderBody();
      notify('info', '已刷新宿主预设列表');
    });

    this.bodyEl.querySelector('#st_purge_restore_defaults')?.addEventListener('click', async () => {
      await createSnapshot(s, '恢复内置默认提示词前自动保护', 'auto');
      s.layers.override.content = DEFAULT_TEXT_GAME_PROMPTS.override;
      s.layers.override.enabled = true;
      s.layers.main.content = DEFAULT_TEXT_GAME_PROMPTS.main;
      s.layers.main.enabled = true;
      s.layers.boost.content = DEFAULT_TEXT_GAME_PROMPTS.boost;
      s.layers.boost.enabled = true;
      s.layers.protocol.content = DEFAULT_TEXT_GAME_PROMPTS.protocol;
      s.layers.protocol.enabled = true;
      s.compaction.anchorText = DEFAULT_TEXT_GAME_PROMPTS.compactionAnchor;
      s.guard.autoRetryEnabled = true;
      s.guard.retryPatterns = [...DEFAULT_REFUSAL_PATTERNS];
      const scopedDefault = createBuiltinScopedRulesSegment();
      const existingIdx = s.segments.findIndex((seg) => seg.id === BUILTIN_SCOPED_RULES_ID);
      if (existingIdx >= 0) {
        s.segments[existingIdx] = scopedDefault;
      } else {
        s.segments.unshift(scopedDefault);
      }
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
      notify('success', '已恢复内置文字游戏默认提示词（破甲层 + 叙事层）与常驻 Scoped Rules（原配置已自动快照）');
    });

    this.bodyEl.querySelector('#st_purge_toggle_cur_session')?.addEventListener('click', () => {
      if (!currentChatId) return;
      if (s.excludeSessions.includes(currentChatId)) {
        s.excludeSessions = s.excludeSessions.filter((id) => id !== currentChatId);
      } else {
        s.excludeSessions = [...s.excludeSessions, currentChatId];
      }
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
    });

    this.bodyEl.querySelectorAll('[data-unexclude-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-unexclude-session');
        s.excludeSessions = s.excludeSessions.filter((id) => id !== target);
        this.saveSettings();
        this.syncInjection();
        this.renderBody();
      });
    });

    this.bodyEl.querySelectorAll('[data-preset-name]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const pname = cb.getAttribute('data-preset-name');
        const key = s.presetMode === 'allowlist' ? 'includePresets' : 'excludePresets';
        if (cb.checked) {
          if (!s[key].includes(pname)) s[key].push(pname);
        } else {
          s[key] = s[key].filter((x) => x !== pname);
        }
        this.saveSettings();
        this.syncInjection();
      });
    });

    // Bind 4 core layers
    for (const key of CORE_LAYER_KEYS) {
      this.bodyEl.querySelector(`[data-layer-enabled="${key}"]`)?.addEventListener('change', (ev) => {
        s.layers[key].enabled = ev.target.checked;
        this.saveSettings();
        this.syncInjection();
      });
      this.bodyEl.querySelector(`[data-layer-role="${key}"]`)?.addEventListener('change', (ev) => {
        s.layers[key].role = Number(ev.target.value) || 0;
        this.saveSettings();
        this.syncInjection();
      });
      this.bodyEl.querySelector(`[data-layer-pos="${key}"]`)?.addEventListener('change', (ev) => {
        s.layers[key].position = Number(ev.target.value);
        this.saveSettings();
        this.syncInjection();
        this.renderBody();
      });
      this.bodyEl.querySelector(`[data-layer-depth="${key}"]`)?.addEventListener('input', (ev) => {
        s.layers[key].depth = Math.max(0, Math.min(999, Number(ev.target.value) || 0));
        this.saveSettings();
        this.syncInjection();
      });
      this.bodyEl.querySelector(`[data-layer-content="${key}"]`)?.addEventListener('input', (ev) => {
        s.layers[key].content = ev.target.value;
        this.saveSettings();
        this.syncInjection();
        const chip = this.bodyEl.querySelector(`[data-layer-card="${key}"] .st-purge-chip`);
        if (chip) {
          chip.textContent = `${ev.target.value.length} 字 · ~${estimateTokens(ev.target.value)} tok`;
        }
      });
    }

    // Bind custom segments
    this.bodyEl.querySelector('#st_purge_add_seg')?.addEventListener('click', async () => {
      await this.maybeAutoSnapshot('新增提示词分段前自动快照');
      s.segments.push({
        id: `seg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        name: `自定义分段 #${s.segments.length + 1}`,
        enabled: true,
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_CHAT,
        depth: 0,
        content: '',
      });
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
    });

    s.segments.forEach((seg, idx) => {
      this.bodyEl.querySelector(`[data-seg-enabled="${idx}"]`)?.addEventListener('change', (ev) => {
        seg.enabled = ev.target.checked;
        this.saveSettings();
        this.syncInjection();
      });
      this.bodyEl.querySelector(`[data-seg-name="${idx}"]`)?.addEventListener('input', (ev) => {
        seg.name = ev.target.value;
        this.saveSettings();
        this.syncInjection();
      });
      this.bodyEl.querySelector(`[data-seg-role="${idx}"]`)?.addEventListener('change', (ev) => {
        seg.role = Number(ev.target.value) || 0;
        this.saveSettings();
        this.syncInjection();
      });
      this.bodyEl.querySelector(`[data-seg-pos="${idx}"]`)?.addEventListener('change', (ev) => {
        seg.position = Number(ev.target.value);
        this.saveSettings();
        this.syncInjection();
        this.renderBody();
      });
      this.bodyEl.querySelector(`[data-seg-depth="${idx}"]`)?.addEventListener('input', (ev) => {
        seg.depth = Math.max(0, Math.min(999, Number(ev.target.value) || 0));
        this.saveSettings();
        this.syncInjection();
      });
      this.bodyEl.querySelector(`[data-seg-content="${idx}"]`)?.addEventListener('input', (ev) => {
        seg.content = ev.target.value;
        this.saveSettings();
        this.syncInjection();
        const chip = this.bodyEl.querySelector(`[data-seg-idx="${idx}"] .st-purge-chip`);
        if (chip) {
          chip.textContent = `${ev.target.value.length} 字 · ~${estimateTokens(ev.target.value)} tok`;
        }
      });
      this.bodyEl.querySelector(`[data-seg-up="${idx}"]`)?.addEventListener('click', () => {
        if (idx <= 0) return;
        const [item] = s.segments.splice(idx, 1);
        s.segments.splice(idx - 1, 0, item);
        this.saveSettings();
        this.syncInjection();
        this.renderBody();
      });
      this.bodyEl.querySelector(`[data-seg-down="${idx}"]`)?.addEventListener('click', () => {
        if (idx >= s.segments.length - 1) return;
        const [item] = s.segments.splice(idx, 1);
        s.segments.splice(idx + 1, 0, item);
        this.saveSettings();
        this.syncInjection();
        this.renderBody();
      });
      this.bodyEl.querySelector(`[data-seg-del="${idx}"]`)?.addEventListener('click', async () => {
        await this.maybeAutoSnapshot(`删除分段「${seg.name}」前自动快照`);
        s.segments.splice(idx, 1);
        this.saveSettings();
        this.syncInjection();
        this.renderBody();
      });
    });
  }

  renderGuardTab() {
    const s = this.getSettings();
    const g = s.guard;
    const ctx = getContextSafe();
    const hasGenerateRaw =
      typeof ctx?.generateRaw === 'function' || typeof ctx?.generateQuietPrompt === 'function';
    const currentChatId = ctx?.chatId ? String(ctx.chatId) : '';
    const canUndoRewrite = Boolean(
      this.guard.lastRewriteRecord &&
        (!this.guard.lastRewriteRecord.chatId ||
          !currentChatId ||
          this.guard.lastRewriteRecord.chatId === currentChatId),
    );
    const tagPairsText = (g.requiredTagPairs || []).map((p) => `${p.open},${p.close}`).join('\n');
    const retryPatternsText = (g.retryPatterns || []).join('\n');

    const logsHtml =
      this.guard.logs.length === 0
        ? `<div class="st-purge-empty">暂无自动续写、拒答重写或重试触发记录。</div>`
        : this.guard.logs
            .map((l) => {
              const cls =
                l.level === 'ok'
                  ? 'badge-pass'
                  : l.level === 'error'
                    ? 'badge-fail'
                    : 'badge-warn';
              return `<div class="st-purge-log-row">
                <div class="st-purge-row">
                  <span class="st-purge-badge ${cls}">${esc(l.action)}</span>
                  <span>${esc(l.reason)}</span>
                </div>
                <span class="st-purge-muted">${esc(l.time)}</span>
              </div>`;
            })
            .join('');

    this.bodyEl.innerHTML = `
      <div class="st-purge-root">
        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <strong>拒答模型重写兜底（复用宿主审校同款 <code>generateRaw</code> 通道）</strong>
            <span class="st-purge-badge ${hasGenerateRaw ? 'badge-pass' : 'badge-warn'}">${
              this.guard.rewriteInFlight
                ? '正在重写正文…'
                : hasGenerateRaw
                  ? '宿主 generateRaw 就绪'
                  : '宿主未暴露 generateRaw'
            }</span>
          </div>
          <div class="st-purge-muted">
            检测到拒答时，直接复用当前宿主模型的 <code>generateRaw</code> 通道（无需额外填写 API Key，密钥由宿主隔离），携带 Purge 破甲/叙事规则与前文有效历史立即重写一份完整正文并原地替换。
          </div>

          <div class="st-purge-row">
            <label class="st-purge-field" style="min-width:260px;">
              <span class="st-purge-field-label">检测到拒答时的处理策略</span>
              <select class="text_pole" id="st_purge_refusal_action">
                <option value="rewrite" ${g.refusalAction === 'rewrite' ? 'selected' : ''}>检测到拒答立即用模型重写正文（推荐）</option>
                <option value="retry_then_rewrite" ${g.refusalAction === 'retry_then_rewrite' ? 'selected' : ''}>先重生成重试达上限后，再用模型重写</option>
                <option value="retry" ${g.refusalAction === 'retry' ? 'selected' : ''}>仅使用宿主重生成重试（不调用重写）</option>
              </select>
            </label>
          </div>

          <div class="st-purge-grid-2">
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_rewrite_empty_short" ${g.rewriteOnEmptyOrShort ? 'checked' : ''} />
              <span>空回复 / 过短时也改用模型重写</span>
            </label>
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_rewrite_fallback" ${g.rewriteFallbackToRetry ? 'checked' : ''} />
              <span>重写失败时自动回退宿主重生成</span>
            </label>
          </div>

          <div class="st-purge-row">
            <label class="st-purge-field">
              <span class="st-purge-field-label">参考前文楼层数 (2–80)</span>
              <input type="number" min="2" max="80" class="text_pole" id="st_purge_rewrite_floors" value="${g.rewriteMaxHistoryFloors}" />
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">每楼最大字符数 (400–8000)</span>
              <input type="number" min="400" max="8000" step="200" class="text_pole" id="st_purge_rewrite_chars" value="${g.rewriteMaxCharsPerFloor}" />
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">重写最大输出 Tokens (512–16384)</span>
              <input type="number" min="512" max="16384" step="256" class="text_pole" id="st_purge_rewrite_tokens" value="${g.rewriteMaxTokens}" />
            </label>
          </div>

          <div class="st-purge-field">
            <span class="st-purge-field-label">重写附加指令（可选，留空则使用内置破甲与前文格式沿用规则）</span>
            <textarea class="st-purge-textarea" id="st_purge_rewrite_custom" rows="2" placeholder="例如：保持细腻感官描写，确保结尾保留 3 个选项…">${esc(g.rewriteCustomPrompt || '')}</textarea>
          </div>

          <div class="st-purge-row">
            <button type="button" class="menu_button" id="st_purge_manual_rewrite" ${this.guard.rewriteInFlight ? 'disabled' : ''}>
              <i class="fa-solid fa-pen-nib"></i> ${this.guard.rewriteInFlight ? '重写进行中…' : '手动重写最新回复'}
            </button>
            ${
              canUndoRewrite
                ? `<button type="button" class="menu_button" id="st_purge_undo_rewrite">
                    <i class="fa-solid fa-rotate-left"></i> 还原第 #${this.guard.lastRewriteRecord.floorIndex} 楼重写前原文
                  </button>`
                : ''
            }
          </div>
        </div>

        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <strong>断流 / 截断自动续写与拒答检测规则</strong>
            <span class="st-purge-muted">手动点击「停止生成」会自动中止本次续写/重写/重试</span>
          </div>
          <div class="st-purge-grid-2">
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_auto_continue" ${g.autoContinueEnabled ? 'checked' : ''} />
              <span>开启断流 / 未闭合标签自动续写</span>
            </label>
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_auto_retry" ${g.autoRetryEnabled ? 'checked' : ''} />
              <span>开启拒答 / 空回复 / 异常短语自动拦截</span>
            </label>
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_check_tags" ${g.checkUnclosedTags ? 'checked' : ''} />
              <span>检测成对标签未闭合（如 &lt;now_plot&gt;）</span>
            </label>
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_check_end" ${g.checkTruncatedEnding ? 'checked' : ''} />
              <span>检测句末非正常标点截断</span>
            </label>
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_retry_empty" ${g.retryOnEmpty ? 'checked' : ''} />
              <span>空回复自动触发拦截</span>
            </label>
          </div>

          <div class="st-purge-row">
            <label class="st-purge-field">
              <span class="st-purge-field-label">最大连续续写次数 (1–5)</span>
              <input type="number" min="1" max="5" class="text_pole" id="st_purge_max_continue" value="${g.maxContinueAttempts}" />
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">最大重试次数 (1–5)</span>
              <input type="number" min="1" max="5" class="text_pole" id="st_purge_max_retry" value="${g.maxRetryAttempts}" />
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">最小回复字数阈值 (0=不限)</span>
              <input type="number" min="0" max="5000" class="text_pole" id="st_purge_min_chars" value="${g.minReplyChars}" />
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">触发冷却延迟 (ms)</span>
              <input type="number" min="300" max="15000" step="100" class="text_pole" id="st_purge_cooldown" value="${g.cooldownMs}" />
            </label>
          </div>

          <div class="st-purge-field">
            <span class="st-purge-field-label">必须闭合的成对标签（每行一组：<code>开标签,闭标签</code>；仅在回复中出现开标签时校验）</span>
            <textarea class="st-purge-textarea" id="st_purge_tag_pairs" rows="3">${esc(tagPairsText)}</textarea>
          </div>

          <div class="st-purge-field">
            <span class="st-purge-field-label">拒答 / 异常检测关键词（每行一个，大小写不敏感，命中即触发重写或重试）</span>
            <textarea class="st-purge-textarea" id="st_purge_retry_patterns" rows="3" placeholder="例如：&#10;作为AI&#10;我无法满足&#10;I cannot fulfill">${esc(retryPatternsText)}</textarea>
          </div>
        </div>

        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <strong>最近护盾事件日志（${this.guard.logs.length}）</strong>
            <button type="button" class="menu_button" id="st_purge_clear_logs">清空日志</button>
          </div>
          <div class="st-purge-log-list">${logsHtml}</div>
        </div>
      </div>
    `;

    const bindCheck = (sel, key) => {
      this.bodyEl.querySelector(sel)?.addEventListener('change', (ev) => {
        g[key] = ev.target.checked;
        this.saveSettings();
      });
    };
    bindCheck('#st_purge_auto_continue', 'autoContinueEnabled');
    bindCheck('#st_purge_auto_retry', 'autoRetryEnabled');
    bindCheck('#st_purge_check_tags', 'checkUnclosedTags');
    bindCheck('#st_purge_check_end', 'checkTruncatedEnding');
    bindCheck('#st_purge_retry_empty', 'retryOnEmpty');
    bindCheck('#st_purge_rewrite_empty_short', 'rewriteOnEmptyOrShort');
    bindCheck('#st_purge_rewrite_fallback', 'rewriteFallbackToRetry');

    this.bodyEl.querySelector('#st_purge_refusal_action')?.addEventListener('change', (ev) => {
      g.refusalAction = ev.target.value || 'rewrite';
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_rewrite_floors')?.addEventListener('input', (ev) => {
      g.rewriteMaxHistoryFloors = Math.max(2, Math.min(80, Number(ev.target.value) || 24));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_rewrite_chars')?.addEventListener('input', (ev) => {
      g.rewriteMaxCharsPerFloor = Math.max(400, Math.min(8000, Number(ev.target.value) || 2000));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_rewrite_tokens')?.addEventListener('input', (ev) => {
      g.rewriteMaxTokens = Math.max(512, Math.min(16384, Number(ev.target.value) || 4096));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_rewrite_custom')?.addEventListener('input', (ev) => {
      g.rewriteCustomPrompt = ev.target.value;
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_manual_rewrite')?.addEventListener('click', () => {
      void this.handleManualRewriteLatest();
    });
    this.bodyEl.querySelector('#st_purge_undo_rewrite')?.addEventListener('click', () => {
      void this.handleUndoLastRewrite();
    });

    this.bodyEl.querySelector('#st_purge_max_continue')?.addEventListener('input', (ev) => {
      g.maxContinueAttempts = Math.max(1, Math.min(5, Number(ev.target.value) || 2));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_max_retry')?.addEventListener('input', (ev) => {
      g.maxRetryAttempts = Math.max(1, Math.min(5, Number(ev.target.value) || 2));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_min_chars')?.addEventListener('input', (ev) => {
      g.minReplyChars = Math.max(0, Math.min(5000, Number(ev.target.value) || 0));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_cooldown')?.addEventListener('input', (ev) => {
      g.cooldownMs = Math.max(300, Math.min(15000, Number(ev.target.value) || 1500));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_tag_pairs')?.addEventListener('input', (ev) => {
      g.requiredTagPairs = ev.target.value
        .split(/\r?\n/)
        .map((line) => line.split(',').map((x) => x.trim()))
        .filter((parts) => parts.length >= 2 && parts[0] && parts[1])
        .map(([open, close]) => ({ open, close }));
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_retry_patterns')?.addEventListener('input', (ev) => {
      g.retryPatterns = ev.target.value
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean);
      this.saveSettings();
    });
    this.bodyEl.querySelector('#st_purge_clear_logs')?.addEventListener('click', () => {
      this.guard.clearLogs();
    });
  }

  renderCompactionTab() {
    const s = this.getSettings();
    const c = s.compaction;
    const report = this.syncInjection();
    const st = report.compaction;
    const fillClass =
      st.usagePercent >= 90 ? 'is-danger' : st.usagePercent >= st.thresholdPercent ? 'is-warn' : '';

    this.bodyEl.innerHTML = `
      <div class="st-purge-root">
        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <strong>上下文占用实时监控</strong>
            <span class="st-purge-badge ${st.shouldPin ? 'badge-pass' : 'badge-warn'}">${esc(st.statusReason)}</span>
          </div>
          <div class="st-purge-progress-track">
            <div class="st-purge-progress-fill ${fillClass}" style="width:${Math.min(100, st.usagePercent)}%;"></div>
          </div>
          <div class="st-purge-row" style="justify-content:space-between;">
            <span class="st-purge-muted">当前聊天可见消息：<strong>${st.visibleMessages}</strong> 楼 · 估算 <strong>${st.chatTokens}</strong> / ${st.maxContext} tokens</span>
            <span class="st-purge-chip">${st.usagePercent}%（触发线 ${st.thresholdPercent}%）</span>
          </div>
        </div>

        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_comp_enabled" ${c.enabled ? 'checked' : ''} />
              <strong>启用上下文压缩保护（Compaction Guard）</strong>
            </label>
            <button type="button" class="menu_button" id="st_purge_comp_seed">从当前主注入层导入锚点</button>
          </div>
          <div class="st-purge-row">
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_comp_always" ${c.alwaysPin ? 'checked' : ''} />
              <span>始终钉住保护锚点（不等待阈值）</span>
            </label>
          </div>
          <div class="st-purge-row">
            <label class="st-purge-field">
              <span class="st-purge-field-label">触发阈值百分比 (30%–98%)</span>
              <input type="number" min="30" max="98" class="text_pole" id="st_purge_comp_threshold" value="${c.thresholdPercent}" />
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">锚点角色</span>
              <select class="text_pole" id="st_purge_comp_role">
                <option value="0" ${c.role === 0 ? 'selected' : ''}>System</option>
                <option value="1" ${c.role === 1 ? 'selected' : ''}>User</option>
                <option value="2" ${c.role === 2 ? 'selected' : ''}>Assistant</option>
              </select>
            </label>
            <label class="st-purge-field">
              <span class="st-purge-field-label">锚点插入深度 (@D)</span>
              <input type="number" min="0" max="999" class="text_pole" id="st_purge_comp_depth" value="${c.depth}" />
            </label>
          </div>
          <div class="st-purge-field">
            <span class="st-purge-field-label">保护锚点提示词（长对话接近窗口上限时自动钉住，防止早期规则/格式要求被裁剪丢失）</span>
            <textarea class="st-purge-textarea" id="st_purge_comp_anchor" rows="4" placeholder="例如：核心文风约束、关键人设事实或输出格式标签要求…">${esc(c.anchorText)}</textarea>
          </div>
        </div>
      </div>
    `;

    this.bodyEl.querySelector('#st_purge_comp_enabled')?.addEventListener('change', (ev) => {
      c.enabled = ev.target.checked;
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
    });
    this.bodyEl.querySelector('#st_purge_comp_always')?.addEventListener('change', (ev) => {
      c.alwaysPin = ev.target.checked;
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
    });
    this.bodyEl.querySelector('#st_purge_comp_threshold')?.addEventListener('input', (ev) => {
      c.thresholdPercent = Math.max(30, Math.min(98, Number(ev.target.value) || 75));
      this.saveSettings();
      this.syncInjection();
    });
    this.bodyEl.querySelector('#st_purge_comp_role')?.addEventListener('change', (ev) => {
      c.role = Number(ev.target.value) || 0;
      this.saveSettings();
      this.syncInjection();
    });
    this.bodyEl.querySelector('#st_purge_comp_depth')?.addEventListener('input', (ev) => {
      c.depth = Math.max(0, Math.min(999, Number(ev.target.value) || 4));
      this.saveSettings();
      this.syncInjection();
    });
    this.bodyEl.querySelector('#st_purge_comp_anchor')?.addEventListener('input', (ev) => {
      c.anchorText = ev.target.value;
      this.saveSettings();
      this.syncInjection();
    });
    this.bodyEl.querySelector('#st_purge_comp_seed')?.addEventListener('click', () => {
      const seed = (s.layers.main.content || '').trim();
      if (!seed) {
        notify('warning', '主注入层内容为空，无法提取');
        return;
      }
      c.anchorText = seed;
      this.saveSettings();
      this.syncInjection();
      this.renderBody();
      notify('success', '已从主注入层复制到保护锚点');
    });
  }

  renderSnapshotsTab() {
    const s = this.getSettings();
    const listHtml =
      s.snapshots.length === 0
        ? `<div class="st-purge-empty">尚未保存配置快照。点击上方「立即创建快照」即可记录当前完整配置。</div>`
        : s.snapshots
            .map((sn) => {
              const timeStr = new Date(sn.createdAt).toLocaleString();
              return `<div class="st-purge-snap-row">
                <div style="display:flex;flex-direction:column;gap:2px;">
                  <div class="st-purge-row">
                    <strong>${esc(sn.note)}</strong>
                    <code class="st-purge-chip">#${esc(sn.hash)}</code>
                    <span class="st-purge-muted">${esc(timeStr)}</span>
                  </div>
                  <div class="st-purge-muted">${esc(sn.summary || '')}</div>
                </div>
                <div class="st-purge-row">
                  <button type="button" class="menu_button" data-snap-rollback="${esc(sn.id)}">一键回滚</button>
                  <button type="button" class="menu_button redWarningBG" data-snap-del="${esc(sn.id)}">删除</button>
                </div>
              </div>`;
            })
            .join('');

    this.bodyEl.innerHTML = `
      <div class="st-purge-root">
        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <strong>配置快照与安全回滚（最多保留 ${s.maxSnapshots} 份）</strong>
            <label class="checkbox_label">
              <input type="checkbox" id="st_purge_auto_snap" ${s.autoSnapshot ? 'checked' : ''} />
              <span>关键变更前自动快照</span>
            </label>
          </div>
          <div class="st-purge-row">
            <input type="text" class="text_pole" id="st_purge_snap_note" placeholder="快照备注（如：测试星月夜预设前）…" style="flex:1;" />
            <button type="button" class="menu_button" id="st_purge_create_snap">立即创建快照</button>
          </div>
          <div class="st-purge-row">
            <button type="button" class="menu_button" id="st_purge_export_json">导出配置备份 (.json)</button>
            <button type="button" class="menu_button" id="st_purge_import_json">导入备份恢复 (.json)</button>
            <input type="file" id="st_purge_import_file" accept=".json" style="display:none;" />
          </div>
        </div>

        <div class="st-purge-card">
          <strong>历史快照列表（${s.snapshots.length}）</strong>
          <div class="st-purge-snap-list">${listHtml}</div>
        </div>
      </div>
    `;

    this.bodyEl.querySelector('#st_purge_auto_snap')?.addEventListener('change', (ev) => {
      s.autoSnapshot = ev.target.checked;
      this.saveSettings();
    });

    this.bodyEl.querySelector('#st_purge_create_snap')?.addEventListener('click', async () => {
      const noteInput = this.bodyEl.querySelector('#st_purge_snap_note');
      const note = noteInput?.value?.trim() || '手动快照';
      const { entry } = await createSnapshot(s, note, 'manual');
      this.saveSettings();
      notify('success', `快照已保存：#${entry.hash} (${entry.note})`);
      this.renderBody();
    });

    this.bodyEl.querySelector('#st_purge_export_json')?.addEventListener('click', () => {
      const json = exportSettingsBundle(s);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `st-purge-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify('success', '已导出配置备份 JSON');
    });

    const fileInput = this.bodyEl.querySelector('#st_purge_import_file');
    this.bodyEl.querySelector('#st_purge_import_json')?.addEventListener('click', () => {
      fileInput?.click();
    });
    fileInput?.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        await importSettingsBundle(s, text);
        this.saveSettings();
        this.syncInjection();
        this.renderBody();
        notify('success', `已从「${file.name}」恢复配置（导入前已自动快照）`);
      } catch (err) {
        notify('error', `导入失败：${err?.message || err}`);
      }
    });

    this.bodyEl.querySelectorAll('[data-snap-rollback]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const snapId = btn.getAttribute('data-snap-rollback');
        try {
          const target = await rollbackToSnapshot(s, snapId);
          this.saveSettings();
          this.syncInjection();
          this.renderBody();
          notify('success', `已一键回滚至「${target.note}」（回滚前状态已自动备份）`);
        } catch (err) {
          notify('error', `回滚失败：${err?.message || err}`);
        }
      });
    });

    this.bodyEl.querySelectorAll('[data-snap-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const snapId = btn.getAttribute('data-snap-del');
        s.snapshots = s.snapshots.filter((x) => x.id !== snapId);
        this.saveSettings();
        this.renderBody();
      });
    });
  }

  renderDiagnosticsTab() {
    const ctx = getContextSafe();
    const s = this.getSettings();
    const diag = runSelfCheck({
      settings: s,
      ctx,
      injector: this.injector,
      guard: this.guard,
      presetName: getSelectedPresetName(ctx),
      availablePresets: getAllPresetNames(ctx),
    });
    this.lastDiag = diag;

    const rowsHtml = diag.checks
      .map((c) => {
        const cls =
          c.status === 'PASS' ? 'badge-pass' : c.status === 'FAIL' ? 'badge-fail' : 'badge-warn';
        return `<div class="st-purge-diag-row">
          <div class="st-purge-row">
            <span class="st-purge-badge ${cls}">${c.status}</span>
            <strong>${esc(c.name)}</strong>
          </div>
          <span class="st-purge-muted">${esc(c.detail)}</span>
        </div>`;
      })
      .join('');

    this.bodyEl.innerHTML = `
      <div class="st-purge-root">
        <div class="st-purge-card">
          <div class="st-purge-card-head">
            <div class="st-purge-row">
              <strong>逐层状态自检</strong>
              <span class="st-purge-badge badge-pass">PASS ${diag.summary.pass}</span>
              <span class="st-purge-badge badge-warn">WARN ${diag.summary.warn}</span>
              <span class="st-purge-badge ${diag.summary.fail > 0 ? 'badge-fail' : 'badge-pass'}">FAIL ${diag.summary.fail}</span>
            </div>
            <div class="st-purge-row">
              <button type="button" class="menu_button" id="st_purge_rerun_diag">重新自检</button>
              <button type="button" class="menu_button" id="st_purge_copy_diag">复制脱敏诊断报告</button>
            </div>
          </div>
          <div class="st-purge-diag-list">${rowsHtml}</div>
        </div>
      </div>
    `;

    this.bodyEl.querySelector('#st_purge_rerun_diag')?.addEventListener('click', () => {
      this.syncInjection();
      this.renderBody();
      notify('info', '自检已刷新');
    });

    this.bodyEl.querySelector('#st_purge_copy_diag')?.addEventListener('click', async () => {
      const txt = formatDiagnosticText(diag);
      try {
        await navigator.clipboard.writeText(txt);
        notify('success', '已复制脱敏诊断报告');
      } catch {
        notify('info', '复制权限受限，已在控制台打印诊断报告');
        console.info(txt);
      }
    });
  }
}

const app = new PurgeExtensionApp();

// Expose clean debug/integration handle on window (without touching any secrets)
window.__ST_PURGE__ = {
  version: '1.3.0',
  openInspector: () => app.openInspector(),
  sync: () => app.syncInjection(),
  getLastReport: () => app.injector.lastReport,
  runSelfCheck: () => {
    const ctx = getContextSafe();
    return runSelfCheck({
      settings: app.getSettings(),
      ctx,
      injector: app.injector,
      guard: app.guard,
      presetName: getSelectedPresetName(ctx),
      availablePresets: getAllPresetNames(ctx),
    });
  },
};

function bootstrap() {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => app.init(), { once: true });
  } else {
    app.init();
  }
}

bootstrap();
