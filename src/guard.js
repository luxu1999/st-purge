/**
 * Continue, Retry & Refusal-Rewrite Guard:
 * Detects truncated/unclosed-tag outputs (auto-continue) and refusal/empty/abnormal outputs
 * (immediate `generateRaw` refusal rewrite or `Generate('regenerate')` auto-retry),
 * with strict attempt caps, anti-loop fingerprints, undo snapshot, and immediate cancellation
 * on manual stop or chat switch.
 */

const CLEAN_END_RE = /[。！？!?.…»」』”"）)\]>~`]\s*$/;

function quickHash(str) {
  const s = String(str ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Pure heuristic inspector for an assistant message string.
 * Returns `{ action: 'none' | 'continue' | 'retry', category: string, reason: string }`.
 *
 * Categories:
 * - 'refusal': matched a refusal / OOC safety-boilerplate phrase (checked BEFORE minReplyChars so
 *              short refusals like "我无法生成。" are still classified as refusal!)
 * - 'empty': blank reply
 * - 'short': shorter than minReplyChars
 * - 'unclosed_tags': paired structural tags missing closing tag
 * - 'truncated': mid-sentence cutoff
 * - 'none': clean
 */
export function analyzeAssistantMessage(text, guardCfg = {}) {
  const raw = typeof text === 'string' ? text : '';
  const trimmed = raw.trim();

  // 1. Retry / Refusal checks
  if (guardCfg.autoRetryEnabled) {
    if (guardCfg.retryOnEmpty !== false && trimmed.length === 0) {
      return {
        action: 'retry',
        category: 'empty',
        reason: '回复为空（可能断流或模型无输出）',
      };
    }

    // Check refusal patterns BEFORE minReplyChars so short refusals (e.g. "我无法生成。") are accurately tagged as 'refusal'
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
          missingCloses.push(
            `${pair.open} 缺少闭合 ${pair.close}（开 ${openCount} / 闭 ${closeCount}）`,
          );
        }
      }
      if (missingCloses.length > 0) {
        return {
          action: 'continue',
          category: 'unclosed_tags',
          reason: `检测到未闭合标签：${missingCloses.join('；')}`,
        };
      }
    }

    if (guardCfg.checkTruncatedEnding && !CLEAN_END_RE.test(trimmed)) {
      return {
        action: 'continue',
        category: 'truncated',
        reason: `末尾疑似未完结截断（结尾片段：…${trimmed.slice(-18)}）`,
      };
    }
  }

  return { action: 'none', category: 'none', reason: '输出完整，无需干预' };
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

export class ContinueRetryGuard {
  constructor() {
    this.manualStopped = false;
    this.pendingTimer = null;
    this.continueCount = 0;
    this.retryCount = 0;
    this.lastMessageKey = '';
    this.lastGenerationMode = null;
    this.rewriteInFlight = false;
    this.rewriteToken = 0;
    this.handledRewriteKeys = new Set();
    /** Last successful rewrite snapshot for 1-click undo in the Guard tab */
    this.lastRewriteRecord = null;
    this.logs = [];
    this.onLogChange = null;
    this.onStateChange = null;
  }

  notifyState() {
    if (typeof this.onStateChange === 'function') {
      try {
        this.onStateChange();
      } catch {
        // ignore UI callback error
      }
    }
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

  invalidateInFlightRewrite(reason) {
    if (this.rewriteInFlight) {
      this.rewriteToken += 1;
      this.rewriteInFlight = false;
      if (reason) this.addLog('info', '已中止重写', reason);
      this.notifyState();
    }
  }

  onGenerationStarted(mode) {
    this.cancelPending();
    this.invalidateInFlightRewrite('开始新一轮生成，已中止挂起的拒答重写');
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
    this.invalidateInFlightRewrite('检测到手动停止生成，已取消正在进行的拒答重写');
  }

  onChatChanged() {
    this.manualStopped = false;
    this.continueCount = 0;
    this.retryCount = 0;
    this.lastMessageKey = '';
    this.lastGenerationMode = null;
    this.cancelPending();
    this.invalidateInFlightRewrite('切换聊天，已取消拒答重写');
  }

  rememberRewriteKey(key) {
    if (!key) return;
    this.handledRewriteKeys.add(key);
    if (this.handledRewriteKeys.size > 100) {
      const first = this.handledRewriteKeys.values().next().value;
      if (first) this.handledRewriteKeys.delete(first);
    }
  }

  /**
   * Executes a refusal rewrite via `triggerRewrite` with full race/cancellation & anti-loop protection.
   */
  async executeRefusalRewrite({
    chatId,
    floorIndex,
    swipeId,
    originalText,
    reason,
    triggerRewrite,
    fallbackRetry = null,
    isManual = false,
  }) {
    if (this.rewriteInFlight) return { ok: false, skipped: true, reason: '已有重写任务进行中' };
    if (typeof triggerRewrite !== 'function') {
      this.addLog('warn', '无法重写', '当前环境未挂载拒答重写回调');
      return { ok: false, reason: '未挂载重写回调' };
    }

    const fingerprint = `${chatId || ''}:${floorIndex}:${swipeId}:${quickHash(originalText)}`;
    if (!isManual && this.handledRewriteKeys.has(fingerprint)) {
      return { ok: false, skipped: true, reason: '该楼层已执行过拒答重写，跳过防循环' };
    }

    this.rememberRewriteKey(fingerprint);
    this.rewriteInFlight = true;
    const myToken = (this.rewriteToken += 1);
    this.addLog(
      'info',
      isManual ? '手动模型重写中' : '拒答自动重写中',
      `${reason} → 正在调用宿主模型直接生成正文…`,
    );
    this.notifyState();

    try {
      const result = await triggerRewrite({
        chatId,
        floorIndex,
        swipeId,
        originalText,
        reason,
        isCancelled: () => myToken !== this.rewriteToken || this.manualStopped,
      });

      if (myToken !== this.rewriteToken || this.manualStopped) {
        return { ok: false, cancelled: true, reason: '重写已被取消或聊天已切换' };
      }

      if (result?.ok && typeof result.text === 'string' && result.text.trim()) {
        const postFingerprint = `${chatId || ''}:${floorIndex}:${swipeId}:${quickHash(result.text)}`;
        this.rememberRewriteKey(postFingerprint);
        this.lastRewriteRecord = {
          chatId: chatId || '',
          floorIndex,
          swipeId,
          originalText,
          rewrittenText: result.text,
          reason,
          elapsedMs: result.elapsedMs || 0,
          timestamp: new Date().toLocaleTimeString(),
        };
        this.continueCount = 0;
        this.retryCount = 0;
        this.addLog(
          'ok',
          '拒答重写完成',
          `第 #${floorIndex} 楼已由模型直接生成正文（${result.charCount || result.text.length} 字 · ${((result.elapsedMs || 0) / 1000).toFixed(1)}s）`,
        );
        return result;
      }

      const failReason = result?.reason || '重写未产出有效正文';
      this.addLog('warn', '拒答重写未生效', failReason);

      if (!isManual && typeof fallbackRetry === 'function') {
        fallbackRetry(failReason);
      }
      return { ok: false, reason: failReason };
    } catch (err) {
      const msg = String(err?.message || err);
      this.addLog('error', '拒答重写失败', msg);
      if (!isManual && typeof fallbackRetry === 'function') {
        fallbackRetry(msg);
      }
      return { ok: false, reason: msg };
    } finally {
      if (myToken === this.rewriteToken) {
        this.rewriteInFlight = false;
        this.notifyState();
      }
    }
  }

  /**
   * Called after `GENERATION_ENDED` to decide whether to rewrite on refusal, auto-continue, or auto-retry.
   */
  handleGenerationCompleted({ settings, scopeAllowed, ctx, triggerGenerate, triggerRewrite }) {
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

    const swipeId = Number.isInteger(Number(lastMsg.swipe_id)) ? Number(lastMsg.swipe_id) : 0;
    const msgText =
      Array.isArray(lastMsg.swipes) && typeof lastMsg.swipes[swipeId] === 'string'
        ? lastMsg.swipes[swipeId]
        : (lastMsg.mes ?? '');

    const msgKey = `${ctx?.chatId || ''}:${lastIdx}`;
    if (msgKey !== this.lastMessageKey) {
      this.lastMessageKey = msgKey;
      this.continueCount = 0;
      this.retryCount = 0;
    }

    const verdict = analyzeAssistantMessage(msgText, cfg);
    if (verdict.action === 'none') {
      if (this.continueCount > 0 || this.retryCount > 0) {
        this.addLog('ok', '校验通过', `消息 #${lastIdx} 已完整闭合`);
      }
      this.continueCount = 0;
      this.retryCount = 0;
      return;
    }

    const cooldownMs = Math.max(20, Number(cfg.cooldownMs) || 1500);

    if (verdict.action === 'continue') {
      const maxC = Math.max(1, Number(cfg.maxContinueAttempts) || 2);
      if (this.continueCount >= maxC) {
        this.addLog(
          'warn',
          '已达续写上限',
          `${verdict.reason}（已续写 ${this.continueCount}/${maxC} 次，停止继续触发）`,
        );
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
      const refusalAction = cfg.refusalAction || 'rewrite';
      const isRewriteEligible =
        typeof triggerRewrite === 'function' &&
        lastIdx > 0 &&
        (verdict.category === 'refusal' || Boolean(cfg.rewriteOnEmptyOrShort));

      // Helper to schedule a standard regenerate retry (respecting maxRetryAttempts)
      const scheduleRegenerate = (reasonText) => {
        const maxR = Math.max(1, Number(cfg.maxRetryAttempts) || 2);
        if (this.retryCount >= maxR) {
          this.addLog(
            'warn',
            '已达重试上限',
            `${reasonText}（已重试 ${this.retryCount}/${maxR} 次，停止继续触发）`,
          );
          return false;
        }
        this.retryCount += 1;
        const attempt = this.retryCount;
        this.addLog('info', `准备自动重试 (${attempt}/${maxR})`, reasonText);
        this.cancelPending();
        this.pendingTimer = setTimeout(() => {
          this.pendingTimer = null;
          if (this.manualStopped) return;
          this.addLog('ok', `触发重试 (${attempt}/${maxR})`, '调用宿主 Generate("regenerate")');
          void Promise.resolve(triggerGenerate('regenerate')).catch((err) => {
            this.addLog('error', '重试失败', String(err?.message || err));
          });
        }, cooldownMs);
        return true;
      };

      // Mode 1 (default): immediate refusal rewrite via host `generateRaw`
      if (isRewriteEligible && refusalAction === 'rewrite') {
        const settleMs = Math.min(250, cooldownMs);
        this.cancelPending();
        this.pendingTimer = setTimeout(() => {
          this.pendingTimer = null;
          if (this.manualStopped) return;
          void this.executeRefusalRewrite({
            chatId: ctx?.chatId || '',
            floorIndex: lastIdx,
            swipeId,
            originalText: msgText,
            reason: verdict.reason,
            triggerRewrite,
            fallbackRetry: cfg.rewriteFallbackToRetry
              ? (errReason) => scheduleRegenerate(`模型重写未成功（${errReason}），回退重生成`)
              : null,
          });
        }, settleMs);
        return;
      }

      // Mode 2: retry up to maxRetryAttempts first, then escalate to `generateRaw` rewrite
      if (isRewriteEligible && refusalAction === 'retry_then_rewrite') {
        const maxR = Math.max(1, Number(cfg.maxRetryAttempts) || 2);
        if (this.retryCount >= maxR) {
          const settleMs = Math.min(250, cooldownMs);
          this.cancelPending();
          this.pendingTimer = setTimeout(() => {
            this.pendingTimer = null;
            if (this.manualStopped) return;
            void this.executeRefusalRewrite({
              chatId: ctx?.chatId || '',
              floorIndex: lastIdx,
              swipeId,
              originalText: msgText,
              reason: `${verdict.reason}（重试 ${this.retryCount}/${maxR} 次仍未通过，切换模型直接重写）`,
              triggerRewrite,
            });
          }, settleMs);
          return;
        }
        scheduleRegenerate(verdict.reason);
        return;
      }

      // Mode 3: classic regenerate retry
      scheduleRegenerate(verdict.reason);
    }
  }
}
