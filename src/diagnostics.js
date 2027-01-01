/**
 * Layer-by-layer Host & Runtime Self-Check Diagnostics (inspired by dsh-purge selfcheck).
 */

import { resolveModelProfile } from './model-profiles.js';

export function runSelfCheck({ settings, ctx, injector, guard, presetName, availablePresets }) {
  const checks = [];
  const push = (id, name, status, detail) => checks.push({ id, name, status, detail });

  // 1. Host identification
  const isRustST = Boolean(typeof window !== 'undefined' && window.__RST_ST_SHIM__);
  const hostName = isRustST ? 'Rust-SillyTavern (ST-Compat)' : 'SillyTavern (Web/Node)';
  push('host', '宿主环境识别', 'PASS', hostName);

  // 2. SillyTavern.getContext()
  const hasCtx = Boolean(ctx && typeof ctx === 'object');
  push(
    'context',
    'SillyTavern.getContext()',
    hasCtx ? 'PASS' : 'FAIL',
    hasCtx ? '上下文接口正常' : '未获取到全局上下文对象',
  );

  // 3. setExtensionPrompt
  const hasSetter = typeof ctx?.setExtensionPrompt === 'function';
  push(
    'setter',
    'setExtensionPrompt() 注入接口',
    hasSetter ? 'PASS' : 'FAIL',
    hasSetter ? '已连通宿主 Prompt 组装管线' : '缺少 setExtensionPrompt，无法向 AI 注入提示词',
  );

  // 4. eventSource
  const hasEvents = Boolean(ctx?.eventSource && typeof ctx.eventSource.on === 'function');
  push(
    'events',
    'eventSource 事件总线',
    hasEvents ? 'PASS' : 'FAIL',
    hasEvents ? '已订阅会话/预设/生成生命周期事件' : '缺少事件总线，无法自动刷新作用域或触发续写',
  );

  // 5. PresetManager
  const presetsCount = Array.isArray(availablePresets) ? availablePresets.length : 0;
  push(
    'presets',
    '预设管理器与当前预设',
    presetName ? 'PASS' : presetsCount > 0 ? 'WARN' : 'WARN',
    presetName
      ? `当前生效预设：「${presetName}」（宿主共检测到 ${presetsCount} 个预设）`
      : `当前未选中命名预设（宿主共检测到 ${presetsCount} 个预设）`,
  );

  // 6. Generate API (for Continue / Retry Guard)
  const hasGenerate =
    typeof ctx?.Generate === 'function' ||
    typeof window?.__RST_ST_SHIM__?.Generate === 'function' ||
    typeof ctx?.executeSlashCommands === 'function';
  push(
    'generate',
    '自动续写 / 重试执行通道',
    hasGenerate ? 'PASS' : 'WARN',
    hasGenerate
      ? '宿主支持 Generate("continue" / "regenerate")'
      : '未检测到 Generate 接口，自动续写/重试可能无法自动触发',
  );

  // 7. Model-specific profile (DeepSeek / Gemini)
  const report = injector?.lastReport;
  const liveProfile = report?.modelProfile || resolveModelProfile(settings?.modelProfile, ctx);
  const profileStatus = !liveProfile.enabled
    ? 'WARN'
    : liveProfile.appliedProfileId === 'generic'
      ? 'WARN'
      : liveProfile.active
        ? 'PASS'
        : 'WARN';
  push(
    'model_profile',
    '模型专用适配 (DeepSeek / Gemini)',
    profileStatus,
    `${liveProfile.label} · 当前模型：${liveProfile.modelId || '未读取'} · ${
      liveProfile.active ? '已注入' : liveProfile.skipReason || liveProfile.reason || '未注入'
    }`,
  );

  // 8. Scope & Active Injections
  if (!report) {
    push('scope', '作用域与注入槽位状态', 'WARN', '尚未执行首次注入同步');
  } else if (!report.scope.allowed) {
    push('scope', '作用域与注入槽位状态', 'WARN', `当前未注入：${report.scope.reason}`);
  } else {
    push(
      'scope',
      '作用域与注入槽位状态',
      report.activeCount > 0 ? 'PASS' : 'WARN',
      report.activeCount > 0
        ? `已激活 ${report.activeCount} 个注入槽位（约 ${report.totalTokens} tokens / ${report.totalChars} 字符）`
        : '作用域已放行，但当前所有已开启层/分段内容均为空',
    );
  }

  // 9. Compaction Guard
  const comp = report?.compaction;
  push(
    'compaction',
    '上下文压缩保护',
    comp?.enabled ? 'PASS' : 'WARN',
    comp
      ? `${comp.statusReason}（当前对话 ${comp.visibleMessages} 条消息，估算 ${comp.chatTokens}/${comp.maxContext} tokens = ${comp.usagePercent}%）`
      : '尚未计算上下文占用',
  );

  // 10. Guard runtime
  const guardOn = Boolean(settings.guard?.autoContinueEnabled || settings.guard?.autoRetryEnabled);
  push(
    'guard',
    '断流续写与异常重试护盾',
    guardOn ? 'PASS' : 'WARN',
    guardOn
      ? `自动续写:${settings.guard.autoContinueEnabled ? '开' : '关'} · 自动重试:${settings.guard.autoRetryEnabled ? '开' : '关'} · 历史日志 ${guard?.logs?.length ?? 0} 条`
      : '续写与重试护盾均处于关闭状态',
  );

  // 11. Snapshots
  const snapCount = Array.isArray(settings.snapshots) ? settings.snapshots.length : 0;
  push(
    'snapshots',
    '配置快照与回滚保护',
    snapCount > 0 ? 'PASS' : 'WARN',
    `已保存 ${snapCount} 份历史快照 · 自动快照:${settings.autoSnapshot ? '开' : '关'}`,
  );

  const summary = {
    pass: checks.filter((c) => c.status === 'PASS').length,
    warn: checks.filter((c) => c.status === 'WARN').length,
    fail: checks.filter((c) => c.status === 'FAIL').length,
  };

  return {
    checkedAt: new Date().toISOString(),
    hostName,
    summary,
    checks,
  };
}

export function formatDiagnosticText(diag) {
  const lines = [
    `=== st-purge 诊断自检报告 ===`,
    `时间: ${diag.checkedAt}`,
    `宿主: ${diag.hostName}`,
    `汇总: PASS=${diag.summary.pass} | WARN=${diag.summary.warn} | FAIL=${diag.summary.fail}`,
    '',
  ];
  for (const c of diag.checks) {
    lines.push(`[${c.status}] ${c.name}: ${c.detail}`);
  }
  return lines.join('\n');
}
