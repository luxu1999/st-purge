/**
 * Deterministic 4-level injection policy evaluator (ported & generalized from dsh-purge granular-injection).
 *
 * Evaluation precedence:
 *   1. `enabled === false` -> deny all
 *   2. `excludeSessions` contains exact `chatId` -> deny all
 *   3. `presetMode`:
 *      - `'all'`       -> allow
 *      - `'allowlist'` -> allow iff `presetName` is non-empty and in `includePresets`
 *      - `'exclude'`   -> deny if `presetName` is in `excludePresets`, or if `presetName` missing while `excludePresets` non-empty
 *   4. Per-layer / per-segment enable & non-empty content check
 */

export function evaluateScopePolicy(settings, runtime = {}) {
  const chatId = runtime.chatId ? String(runtime.chatId) : '';
  const presetName = runtime.presetName ? String(runtime.presetName).trim() : '';
  const steps = [];

  if (!settings.enabled) {
    steps.push({ ok: false, step: '总开关', detail: '插件注入总开关已关闭' });
    return { allowed: false, reason: '插件注入总开关已关闭', steps };
  }
  steps.push({ ok: true, step: '总开关', detail: '已开启' });

  if (chatId && Array.isArray(settings.excludeSessions) && settings.excludeSessions.includes(chatId)) {
    steps.push({
      ok: false,
      step: '会话排除',
      detail: `当前会话 (${chatId}) 在排除列表中，所有层已静默撤下`,
    });
    return { allowed: false, reason: `当前会话 (${chatId}) 已被排除`, steps };
  }
  steps.push({
    ok: true,
    step: '会话排除',
    detail: chatId ? `当前会话 (${chatId}) 未被排除` : '未打开具体会话（预览模式）',
  });

  const mode = settings.presetMode || 'all';
  if (mode === 'allowlist') {
    const list = Array.isArray(settings.includePresets) ? settings.includePresets : [];
    if (list.length === 0) {
      steps.push({ ok: false, step: '预设白名单', detail: '白名单为空，默认不向任何预设注入' });
      return { allowed: false, reason: '预设白名单为空', steps };
    }
    if (!presetName) {
      steps.push({ ok: false, step: '预设白名单', detail: '当前未选中命名预设，无法命中白名单' });
      return { allowed: false, reason: '未识别当前预设，白名单拒绝注入', steps };
    }
    if (!list.includes(presetName)) {
      steps.push({
        ok: false,
        step: '预设白名单',
        detail: `当前预设「${presetName}」不在白名单（${list.length} 项）中`,
      });
      return { allowed: false, reason: `当前预设「${presetName}」未在白名单中`, steps };
    }
    steps.push({ ok: true, step: '预设白名单', detail: `当前预设「${presetName}」已命中白名单` });
  } else if (mode === 'exclude') {
    const list = Array.isArray(settings.excludePresets) ? settings.excludePresets : [];
    if (list.length > 0 && !presetName) {
      steps.push({
        ok: false,
        step: '预设排除名单',
        detail: '无法确认当前预设名称且排除列表非空，为防误注入已暂停',
      });
      return { allowed: false, reason: '预设名称缺失且存在排除规则', steps };
    }
    if (presetName && list.includes(presetName)) {
      steps.push({ ok: false, step: '预设排除名单', detail: `当前预设「${presetName}」已被排除` });
      return { allowed: false, reason: `当前预设「${presetName}」已被排除`, steps };
    }
    steps.push({
      ok: true,
      step: '预设排除名单',
      detail: presetName
        ? `当前预设「${presetName}」未被排除`
        : '排除名单为空，允许生效',
    });
  } else {
    steps.push({
      ok: true,
      step: '预设范围',
      detail: presetName ? `全部预设生效（当前：${presetName}）` : '全部预设生效',
    });
  }

  return { allowed: true, reason: '作用域校验通过', steps };
}
