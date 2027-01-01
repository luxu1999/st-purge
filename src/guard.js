/**
 * Continue & Retry Guard:
 * Detects truncated/unclosed-tag outputs (auto-continue) and empty/abnormal outputs (auto-retry),
 * with strict attempt caps, cooldowns, and immediate cancellation on manual stop or chat switch.
 */

const CLEAN_END_RE = /[。！？!?.…»」』”"）)\]>~`]\s*$/;

/**
 * Pure heuristic inspector for an assistant message string.
 * Returns `{ action: 'none' | 'continue' | 'retry', reason: string, details?: string }`.
 */
export function analyzeAssistantMessage(text, guardCfg = {}) {
  const raw = typeof text === 'string' ? text : '';
  const trimmed = raw.trim();

  // 1. Retry checks (empty / refusal phrases / too short)
  if (guardCfg.autoRetryEnabled) {
    if (guardCfg.retryOnEmpty !== false && trimmed.length === 0) {
      return { action: 'retry', category: 'empty', reason: '回复为空（可能断流或模型无输出）' };
    }
    const patterns = Array.isArray(guardCfg.retryPatterns) ? guardCfg.retryPatterns : [];
    const trimmedLower = trimmed.toLowerCase();
    for (const pat of patterns) {
      if (!pat) continue;
      if (trimmedLower.includes(String(pat).toLowerCase())) {
        return {
          action: 'retry',
          category: 'refusal',
          reason: `命中拒答/异常关键词「${pat.slice(0, 32)}」`,
        };
      }
    }
    const minChars = Number(guardCfg.minReplyChars) || 0;
    if (minChars > 0 && trimmed.length < minChars) {
      return {
        action: 'retry',
        category: 'short',
        reason: `回复长度过短（${trimmed.length} 字 < 阈值 ${minChars} 字）`,
      };
    }
  }

  // 2. Continue checks (unclosed paired tags / mid-sentence truncation)
  if (guardCfg.autoContinueEnabled && trimmed.length > 0) {
    if (guardCfg.checkUnclosedTags !== false) {
      const pairs = Array.isArray(guardCfg.requiredTagPairs) ? guardCfg.requiredTagPairs : [];
      const missingCloses = [];
      for (const pair of pairs) {
        if (!pair?.open || !pair?.close) continue;
        const openCount = countLiteral(trimmed, pair.open);
        const closeCount = countLiteral(trimmed, pair.close);
        if (openCount > closeCount) {
          missingCloses.push(`${pair.open} 缺少闭合 ${pair.close}（开 ${openCount} / 闭 ${closeCount}）`);
        }
      }
      if (missingCloses.length > 0) {
        return {
          action: 'continue',
          reason: `检测到未闭合标签：${missingCloses.join('；')}`,
        };
      }
    }

    if (guardCfg.checkTruncatedEnding && !CLEAN_END_RE.test(trimmed)) {
      return {
        action: 'continue',
        reason: `末尾疑似未完结截断（结尾片段：…${trimmed.slice(-18)}）`,
      };
    }
  }

  return { action: 'none', reason: '输出完整，无需干预' };
}

function countLiteral(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count += 1;
    idx += needle.length;
  }
  return count;
}

export function isContinuityGuardHandlingRefusal(ctx, category) {
  if (globalThis.__ST_CG_HANDLES_REFUSAL__ === true) {
    if (category === 'refusal') return true;
    const cgCfg = ctx?.extensionSettings?.st_continuity_guard;
    if (cgCfg?.refusalRewrite?.rewriteOnEmptyOrShort) return true;
    return false;
  }
  const cg = ctx?.extensionSettings?.st_continuity_guard;
  if (!cg || cg.enabled === false) return false;
  const rr = cg.refusalRewrite;
  if (!rr || rr.enabled === false) return false;
  if (typeof ctx?.generateRaw !== 'function') return false;
  if (category === 'refusal') return true;
  if (rr.rewriteOnEmptyOrShort && (category === 'empty' || category === 'short')) return true;
  return false;
}

export class ContinueRetryGuard {
  constructor() {
    this.manualStopped = false;
    this.pendingTimer = null;
    this.continueCount = 0;
    this.retryCount = 0;
    this.lastMessageKey = '';
    this.lastGenerationMode = null;
    this.logs = [];
    this.onLogChange = null;
  }

  addLog(level, action, reason) {
    this.logs.unshift({
      time: new Date().toLocaleTimeString(),
      level,
      action,
      reason,
    });
    if (this.logs.length > 25) this.logs.length = 25;
    if (typeof this.onLogChange === 'function') {
      try {
        this.onLogChange(this.logs);
      } catch {
        // ignore UI callback error
      }
    }
  }

  clearLogs() {
    this.logs = [];
    if (typeof this.onLogChange === 'function') this.onLogChange(this.logs);
  }

  cancelPending(reason) {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
      if (reason) this.addLog('info', '已取消', reason);
    }
  }

  onGenerationStarted(mode) {
    this.cancelPending();
    this.manualStopped = false;
    this.lastGenerationMode = mode || 'normal';
    if (mode !== 'continue' && mode !== 'regenerate') {
      this.continueCount = 0;
      this.retryCount = 0;
    }
  }

  onGenerationStopped() {
    this.manualStopped = true;
    this.cancelPending('检测到手动停止生成，已取消自动续写/重试');
  }

  onChatChanged() {
    this.manualStopped = false;
    this.continueCount = 0;
    this.retryCount = 0;
    this.lastMessageKey = '';
    this.cancelPending();
  }

  /**
   * Called after `GENERATION_ENDED` / `MESSAGE_RECEIVED` to decide whether to auto-continue or auto-retry.
   */
  handleGenerationCompleted({ settings, scopeAllowed, ctx, triggerGenerate }) {
    const finishedMode = this.lastGenerationMode;
    this.lastGenerationMode = null;

    if (!scopeAllowed) return;
    if (finishedMode === 'impersonate') return;
    const cfg = settings.guard || {};
    if (!cfg.autoContinueEnabled && !cfg.autoRetryEnabled) return;
    if (this.manualStopped) {
      this.manualStopped = false;
      return;
    }

    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const lastIdx = chat.length - 1;
    if (lastIdx < 0) return;
    const lastMsg = chat[lastIdx];
    if (!lastMsg || lastMsg.is_user) return;

    const msgKey = `${ctx?.chatId || ''}:${lastIdx}`;
    if (msgKey !== this.lastMessageKey) {
      this.lastMessageKey = msgKey;
      this.continueCount = 0;
      this.retryCount = 0;
    }

    const verdict = analyzeAssistantMessage(lastMsg.mes ?? '', cfg);
    if (verdict.action === 'none') {
      if (this.continueCount > 0 || this.retryCount > 0) {
        this.addLog('ok', '校验通过', `消息 #${lastIdx} 已完整闭合`);
      }
      this.continueCount = 0;
      this.retryCount = 0;
      return;
    }

    const cooldownMs = Math.max(300, Number(cfg.cooldownMs) || 1500);

    if (verdict.action === 'continue') {
      const maxC = Math.max(1, Number(cfg.maxContinueAttempts) || 2);
      if (this.continueCount >= maxC) {
        this.addLog('warn', '已达续写上限', `${verdict.reason}（已续写 ${this.continueCount}/${maxC} 次，停止继续触发）`);
        return;
      }
      this.continueCount += 1;
      const attempt = this.continueCount;
      this.addLog('info', `准备自动续写 (${attempt}/${maxC})`, verdict.reason);
      this.cancelPending();
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        if (this.manualStopped) return;
        this.addLog('ok', `触发续写 (${attempt}/${maxC})`, '调用宿主 Generate("continue")');
        void Promise.resolve(triggerGenerate('continue')).catch((err) => {
          this.addLog('error', '续写失败', String(err?.message || err));
        });
      }, cooldownMs);
      return;
    }

    if (verdict.action === 'retry') {
      // Yield cleanly when Continuity Guard v1.6.0+ is actively handling refusal rewrite on Call #2
      // so total model calls remain strictly capped at 2 (1 main + 1 Continuity Guard) with zero races.
      if (isContinuityGuardHandlingRefusal(ctx, verdict.category)) {
        this.addLog(
          'info',
          '已交由 Continuity Guard 统一重写',
          `${verdict.reason}（由审校模型第 2 次调用直接重写正文，保持主+副封顶 2 次调用）`,
        );
        return;
      }
      const maxR = Math.max(1, Number(cfg.maxRetryAttempts) || 2);
      if (this.retryCount >= maxR) {
        this.addLog('warn', '已达重试上限', `${verdict.reason}（已重试 ${this.retryCount}/${maxR} 次，停止继续触发）`);
        return;
      }
      this.retryCount += 1;
      const attempt = this.retryCount;
      this.addLog('info', `准备自动重试 (${attempt}/${maxR})`, verdict.reason);
      this.cancelPending();
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        if (this.manualStopped) return;
        this.addLog('ok', `触发重试 (${attempt}/${maxR})`, '调用宿主 Generate("regenerate")');
        void Promise.resolve(triggerGenerate('regenerate')).catch((err) => {
          this.addLog('error', '重试失败', String(err?.message || err));
        });
      }, cooldownMs);
    }
  }
}
