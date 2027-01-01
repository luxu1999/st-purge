/**
 * Prompt injection coordinator: computes active/skipped layers, applies them via official
 * `setExtensionPrompt()`, tracks active slots cleanly, and produces a structured report for
 * the Live Prompt Inspector.
 */

import {
  CORE_LAYER_KEYS,
  SLOT_PREFIX,
  PROMPT_POSITION,
  PROMPT_ROLE,
  estimateTokens,
} from './defaults.js';
import { evaluateScopePolicy } from './policy.js';
import { evaluateCompactionState } from './compaction.js';
import { resolveModelProfile } from './model-profiles.js';

export class PurgeInjector {
  constructor() {
    this.activeSlotKeys = new Set();
    this.lastReport = null;
  }

  /**
   * Resolves runtime context & applies all active layers + custom segments + compaction anchor
   * via `ctx.setExtensionPrompt(...)`. Clears any previously registered slots that became inactive.
   */
  sync(settings, ctx, presetName) {
    const runtime = {
      chatId: ctx?.chatId ?? '',
      presetName: presetName ?? '',
      chat: Array.isArray(ctx?.chat) ? ctx.chat : [],
      maxContext:
        (typeof ctx?.getMaxContextSize === 'function' ? ctx.getMaxContextSize() : null) ||
        Number(ctx?.maxContext) ||
        32768,
    };

    const scope = evaluateScopePolicy(settings, runtime);
    const compaction = evaluateCompactionState(settings, runtime);
    const modelProfile = resolveModelProfile(settings.modelProfile, ctx);
    const substitute =
      typeof ctx?.substituteParams === 'function' ? (t) => String(ctx.substituteParams(t) ?? t) : (t) => t;

    const desiredSlots = new Map();
    const entries = [];

    // 1. Built-in 4 layers: override / main / boost / protocol
    for (const key of CORE_LAYER_KEYS) {
      const layer = settings.layers[key];
      const slotKey = `${SLOT_PREFIX}${key}`;
      const rawText = (layer?.content || '').trim();
      const active = Boolean(scope.allowed && layer?.enabled && rawText.length > 0);
      let skipReason = '';
      if (!scope.allowed) skipReason = scope.reason;
      else if (!layer?.enabled) skipReason = '该层开关未启用';
      else if (!rawText) skipReason = '内容为空';

      const expandedText = active || rawText ? substitute(rawText) : '';
      const entry = {
        kind: 'layer',
        id: key,
        slotKey,
        title: layer?.title || key,
        active,
        skipReason,
        role: layer?.role ?? 0,
        position: layer?.position ?? PROMPT_POSITION.IN_CHAT,
        depth: layer?.depth ?? 0,
        rawText,
        expandedText,
        chars: expandedText.length,
        tokens: estimateTokens(expandedText),
      };
      entries.push(entry);
      if (active) desiredSlots.set(slotKey, entry);
    }

    // 1b. Model-specific operating-policy profile (DeepSeek / Gemini)
    const profileSlotKey = `${SLOT_PREFIX}model_profile`;
    const profileRaw = (modelProfile.prompt || '').trim();
    let profileSkipReason = '';
    if (!scope.allowed) profileSkipReason = scope.reason;
    else if (!modelProfile.enabled) profileSkipReason = '模型专用适配层已关闭';
    else if (modelProfile.appliedProfileId === 'generic') profileSkipReason = modelProfile.reason;
    else if (!profileRaw) profileSkipReason = '所选模型适配提示词为空';
    const profileActive = Boolean(scope.allowed && modelProfile.enabled && profileRaw.length > 0 && !profileSkipReason);
    const profileExpanded = profileRaw ? substitute(profileRaw) : '';
    const profileEntry = {
      kind: 'model_profile',
      id: 'model_profile',
      slotKey: profileSlotKey,
      title: modelProfile.title || '模型专用适配层',
      active: profileActive,
      skipReason: profileSkipReason,
      role: PROMPT_ROLE.SYSTEM,
      position: PROMPT_POSITION.IN_PROMPT,
      depth: 0,
      rawText: profileRaw,
      expandedText: profileExpanded,
      chars: profileExpanded.length,
      tokens: estimateTokens(profileExpanded),
      profileId: modelProfile.appliedProfileId,
      modelId: modelProfile.modelId,
      source: modelProfile.source,
    };
    entries.push(profileEntry);
    if (profileActive) desiredSlots.set(profileSlotKey, profileEntry);

    // 2. User-defined ordered prompt segments
    for (const seg of settings.segments || []) {
      const slotKey = `${SLOT_PREFIX}seg_${seg.id}`;
      const rawText = (seg.content || '').trim();
      const active = Boolean(scope.allowed && seg.enabled && rawText.length > 0);
      let skipReason = '';
      if (!scope.allowed) skipReason = scope.reason;
      else if (!seg.enabled) skipReason = '该分段未启用';
      else if (!rawText) skipReason = '内容为空';

      const expandedText = active || rawText ? substitute(rawText) : '';
      const entry = {
        kind: 'segment',
        id: seg.id,
        slotKey,
        title: seg.name || seg.id,
        active,
        skipReason,
        role: seg.role ?? 0,
        position: seg.position ?? PROMPT_POSITION.IN_CHAT,
        depth: seg.depth ?? 0,
        rawText,
        expandedText,
        chars: expandedText.length,
        tokens: estimateTokens(expandedText),
      };
      entries.push(entry);
      if (active) desiredSlots.set(slotKey, entry);
    }

    // 3. Compaction Guard anchor slot
    const compSlotKey = `${SLOT_PREFIX}compaction_anchor`;
    const compRaw = (settings.compaction?.anchorText || '').trim();
    const compActive = Boolean(scope.allowed && compaction.shouldPin && compRaw.length > 0);
    const compSkipReason = !scope.allowed ? scope.reason : compActive ? '' : compaction.statusReason;
    const compExpanded = compRaw ? substitute(compRaw) : '';
    const compEntry = {
      kind: 'compaction',
      id: 'compaction_anchor',
      slotKey: compSlotKey,
      title: '上下文压缩保护锚点 (Compaction Anchor)',
      active: compActive,
      skipReason: compSkipReason,
      role: settings.compaction?.role ?? 0,
      position: settings.compaction?.position ?? PROMPT_POSITION.IN_CHAT,
      depth: settings.compaction?.depth ?? 4,
      rawText: compRaw,
      expandedText: compExpanded,
      chars: compExpanded.length,
      tokens: estimateTokens(compExpanded),
    };
    entries.push(compEntry);
    if (compActive) desiredSlots.set(compSlotKey, compEntry);

    // 4. Push active slots & clear stale slots cleanly via official `setExtensionPrompt`
    const setter = typeof ctx?.setExtensionPrompt === 'function' ? ctx.setExtensionPrompt : null;
    if (setter) {
      for (const oldKey of Array.from(this.activeSlotKeys)) {
        if (!desiredSlots.has(oldKey)) {
          try {
            setter(oldKey, '', PROMPT_POSITION.NONE, 0, false, 0);
          } catch {
            // ignore host cleanup error
          }
          this.activeSlotKeys.delete(oldKey);
        }
      }

      for (const [slotKey, entry] of desiredSlots.entries()) {
        try {
          // Pass raw text so SillyTavern / Rust-SillyTavern evaluates macros with exact runtime variables
          setter(slotKey, entry.rawText, entry.position, entry.depth, false, entry.role);
          this.activeSlotKeys.add(slotKey);
        } catch (err) {
          entry.active = false;
          entry.skipReason = `注入调用失败: ${err?.message || err}`;
        }
      }
    }

    const activeEntries = entries.filter((e) => e.active);
    const totalChars = activeEntries.reduce((acc, e) => acc + e.chars, 0);
    const totalTokens = activeEntries.reduce((acc, e) => acc + e.tokens, 0);

    this.lastReport = {
      timestamp: Date.now(),
      chatId: runtime.chatId,
      presetName: runtime.presetName,
      scope,
      compaction,
      modelProfile: {
        ...modelProfile,
        active: profileEntry.active,
        skipReason: profileEntry.active ? '' : profileEntry.skipReason || profileSkipReason,
      },
      entries,
      activeCount: activeEntries.length,
      totalChars,
      totalTokens,
      setterAvailable: Boolean(setter),
    };

    return this.lastReport;
  }

  clearAll(ctx) {
    const setter = typeof ctx?.setExtensionPrompt === 'function' ? ctx.setExtensionPrompt : null;
    if (setter) {
      for (const key of Array.from(this.activeSlotKeys)) {
        try {
          setter(key, '', PROMPT_POSITION.NONE, 0, false, 0);
        } catch {
          // ignore
        }
      }
    }
    this.activeSlotKeys.clear();
  }
}
