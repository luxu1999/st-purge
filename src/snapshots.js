/**
 * Configuration Snapshots, Diff Summary, JSON Export/Import & One-Click Safe Rollback.
 * Before every rollback or import, an automatic safety snapshot of the current state is recorded.
 */

import { clonePlain, normalizeSettings, SCHEMA_VERSION, CORE_LAYER_KEYS } from './defaults.js';

/** Strips nested `snapshots` array before hashing/storing a snapshot payload. */
export function extractSnapshotPayload(settings) {
  const copy = clonePlain(settings);
  delete copy.snapshots;
  return copy;
}

/** Deterministic FNV-1a + optional SubtleCrypto SHA-256 short digest (works in sync tests & browsers). */
export async function computeShortHash(payload) {
  const text = JSON.stringify(payload);
  try {
    if (typeof globalThis.crypto?.subtle?.digest === 'function' && typeof TextEncoder !== 'undefined') {
      const bytes = new TextEncoder().encode(text);
      const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      const hex = Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return hex.slice(0, 12);
    }
  } catch {
    // Fallback below
  }
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function summarizeConfigPayload(payload) {
  const activeLayers = CORE_LAYER_KEYS.filter(
    (k) => payload.layers?.[k]?.enabled && (payload.layers?.[k]?.content || '').trim().length > 0,
  ).length;
  const activeSegments = (payload.segments || []).filter(
    (s) => s.enabled && (s.content || '').trim().length > 0,
  ).length;
  const modeMap = { all: '全部预设', allowlist: '白名单', exclude: '排除模式' };
  const modeLabel = modeMap[payload.presetMode] || payload.presetMode;
  return `总开关:${payload.enabled ? '开' : '关'} · ${modeLabel} · 激活层:${activeLayers} · 分段:${activeSegments}`;
}

export async function createSnapshot(settings, note = '手动快照', source = 'manual') {
  const payload = extractSnapshotPayload(settings);
  const hash = await computeShortHash(payload);
  const entry = {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
    note: String(note || '配置快照').trim(),
    source,
    hash,
    summary: summarizeConfigPayload(payload),
    schemaVersion: SCHEMA_VERSION,
    data: payload,
  };

  const maxKeep = Math.max(5, Number(settings.maxSnapshots) || 20);
  const existing = Array.isArray(settings.snapshots) ? settings.snapshots : [];
  // Avoid duplicating identical consecutive auto-snapshots
  if (source === 'auto' && existing[0]?.hash === hash) {
    return { entry: existing[0], deduplicated: true };
  }
  settings.snapshots = [entry, ...existing].slice(0, maxKeep);
  return { entry, deduplicated: false };
}

/**
 * Rolls back `settings` to the specified snapshot ID, automatically creating a pre-rollback
 * safety snapshot first so no user work can ever be accidentally lost.
 */
export async function rollbackToSnapshot(settings, snapshotId) {
  const list = Array.isArray(settings.snapshots) ? settings.snapshots : [];
  const target = list.find((s) => s.id === snapshotId);
  if (!target || !target.data) {
    throw new Error(`找不到快照：${snapshotId}`);
  }

  await createSnapshot(settings, `回滚前自动保护（目标：${target.note}）`, 'pre-rollback');
  const preservedSnapshots = settings.snapshots;
  const restored = normalizeSettings({ ...clonePlain(target.data), snapshots: preservedSnapshots });
  Object.assign(settings, restored);
  return target;
}

export function exportSettingsBundle(settings) {
  return JSON.stringify(
    {
      format: 'st-purge-backup',
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      config: extractSnapshotPayload(settings),
    },
    null,
    2,
  );
}

export async function importSettingsBundle(settings, rawJson) {
  const parsed = JSON.parse(String(rawJson || ''));
  const candidate =
    parsed && typeof parsed === 'object' && parsed.config && typeof parsed.config === 'object'
      ? parsed.config
      : parsed;
  if (!candidate || typeof candidate !== 'object' || !candidate.layers) {
    throw new Error('无效的 Purge 配置备份 JSON（缺少 layers 结构）');
  }
  await createSnapshot(settings, '导入外部备份前自动保护', 'pre-import');
  const preservedSnapshots = settings.snapshots;
  const restored = normalizeSettings({ ...candidate, snapshots: preservedSnapshots });
  Object.assign(settings, restored);
  return restored;
}
