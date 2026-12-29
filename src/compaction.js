/**
 * Compaction Guard: monitors active chat context utilization and pins a protective anchor
 * prompt before context eviction drops critical constraints in long chats.
 */

import { estimateTokens } from './defaults.js';

export function evaluateCompactionState(settings, runtime = {}) {
  const cfg = settings.compaction || {};
  const chat = Array.isArray(runtime.chat) ? runtime.chat : [];
  const maxContext = Math.max(1024, Number(runtime.maxContext) || 128000);

  let chatChars = 0;
  let chatTokens = 0;
  let visibleMessages = 0;

  for (const m of chat) {
    if (!m || m.is_system) continue;
    const body = typeof m.mes === 'string' ? m.mes : '';
    visibleMessages += 1;
    chatChars += body.length;
    chatTokens += estimateTokens(body);
  }

  const usagePercent = Math.min(100, Math.round((chatTokens / maxContext) * 1000) / 10);
  const thresholdPercent = Number(cfg.thresholdPercent) || 75;
  const hasAnchor = Boolean(cfg.anchorText && cfg.anchorText.trim().length > 0);
  const overThreshold = usagePercent >= thresholdPercent;
  const shouldPin = Boolean(cfg.enabled && hasAnchor && (cfg.alwaysPin || overThreshold));

  let statusReason = '未开启压缩保护';
  if (cfg.enabled) {
    if (!hasAnchor) {
      statusReason = '已开启，但保护锚点内容为空';
    } else if (cfg.alwaysPin) {
      statusReason = '已开启（常驻钉住模式）';
    } else if (overThreshold) {
      statusReason = `已触发保护（${usagePercent}% ≥ ${thresholdPercent}% 阈值）`;
    } else {
      statusReason = `监控待命中（当前 ${usagePercent}% < ${thresholdPercent}% 阈值）`;
    }
  }

  return {
    enabled: Boolean(cfg.enabled),
    visibleMessages,
    chatChars,
    chatTokens,
    maxContext,
    usagePercent,
    thresholdPercent,
    overThreshold,
    hasAnchor,
    shouldPin,
    statusReason,
  };
}
