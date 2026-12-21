/**
 * Default configuration schema and constants for st-purge.
 * Zero host-specific code: works in official SillyTavern and Rust-SillyTavern (Windows / Android).
 */

export const EXTENSION_ID = 'st-purge';
export const SETTINGS_KEY = 'st_purge';
export const SCHEMA_VERSION = 1;

/** Official SillyTavern `extension_prompt_types` */
export const PROMPT_POSITION = {
  NONE: -1,
  IN_PROMPT: 0,
  IN_CHAT: 1,
  BEFORE_PROMPT: 2,
};

/** Official SillyTavern `extension_prompt_roles` */
export const PROMPT_ROLE = {
  SYSTEM: 0,
  USER: 1,
  ASSISTANT: 2,
};

export const SLOT_PREFIX = 'st_purge_';

export const POSITION_LABELS = {
  [PROMPT_POSITION.BEFORE_PROMPT]: '顶部 (BEFORE_PROMPT)',
  [PROMPT_POSITION.IN_PROMPT]: '主提示词后 (IN_PROMPT)',
  [PROMPT_POSITION.IN_CHAT]: '聊天深度 (IN_CHAT)',
};

export const ROLE_LABELS = {
  [PROMPT_ROLE.SYSTEM]: 'System',
  [PROMPT_ROLE.USER]: 'User',
  [PROMPT_ROLE.ASSISTANT]: 'Assistant',
};

export function createDefaultSettings() {
  return {
    schemaVersion: SCHEMA_VERSION,
    enabled: true,
    presetMode: 'all', // 'all' | 'allowlist' | 'exclude'
    includePresets: [],
    excludePresets: [],
    excludeSessions: [],
    layers: {
      main: {
        enabled: true,
        title: '主注入层 (Main)',
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_PROMPT,
        depth: 0,
        content: '',
      },
      boost: {
        enabled: false,
        title: '尾部强化层 (Boost)',
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_CHAT,
        depth: 0,
        content: '',
      },
      protocol: {
        enabled: false,
        title: '格式与协议层 (Protocol)',
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_CHAT,
        depth: 1,
        content: '',
      },
    },
    /** User-defined ordered prompt segments */
    segments: [],
    /** Continue & Retry Guard */
    guard: {
      autoContinueEnabled: false,
      autoRetryEnabled: false,
      checkUnclosedTags: true,
      requiredTagPairs: [
        { open: '<now_plot>', close: '</now_plot>' },
        { open: '<summary>', close: '</summary>' },
        { open: '<thinking>', close: '</thinking>' },
      ],
      checkTruncatedEnding: false,
      minReplyChars: 12,
      retryOnEmpty: true,
      retryPatterns: [],
      maxContinueAttempts: 2,
      maxRetryAttempts: 2,
      cooldownMs: 1500,
    },
    /** Compaction Guard (protects critical instructions from context eviction) */
    compaction: {
      enabled: false,
      thresholdPercent: 75,
      alwaysPin: false,
      role: PROMPT_ROLE.SYSTEM,
      position: PROMPT_POSITION.IN_CHAT,
      depth: 4,
      anchorText: '',
    },
    /** Snapshots & Rollback */
    autoSnapshot: true,
    maxSnapshots: 20,
    snapshots: [],
  };
}

export function clonePlain(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Merges persisted user settings onto default schema safely (forward/backward compatible).
 */
export function normalizeSettings(raw) {
  const base = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return base;

  const out = {
    ...base,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    presetMode: ['all', 'allowlist', 'exclude'].includes(raw.presetMode)
      ? raw.presetMode
      : base.presetMode,
    includePresets: Array.isArray(raw.includePresets)
      ? [...new Set(raw.includePresets.map(String).filter(Boolean))]
      : [],
    excludePresets: Array.isArray(raw.excludePresets)
      ? [...new Set(raw.excludePresets.map(String).filter(Boolean))]
      : [],
    excludeSessions: Array.isArray(raw.excludeSessions)
      ? [...new Set(raw.excludeSessions.map(String).filter(Boolean))]
      : [],
    autoSnapshot: typeof raw.autoSnapshot === 'boolean' ? raw.autoSnapshot : base.autoSnapshot,
    maxSnapshots:
      typeof raw.maxSnapshots === 'number' && raw.maxSnapshots >= 5 && raw.maxSnapshots <= 50
        ? Math.floor(raw.maxSnapshots)
        : base.maxSnapshots,
  };

  for (const key of ['main', 'boost', 'protocol']) {
    const src = raw.layers?.[key];
    if (src && typeof src === 'object') {
      out.layers[key] = {
        ...base.layers[key],
        enabled: typeof src.enabled === 'boolean' ? src.enabled : base.layers[key].enabled,
        title: typeof src.title === 'string' && src.title.trim() ? src.title : base.layers[key].title,
        role: [0, 1, 2].includes(Number(src.role)) ? Number(src.role) : base.layers[key].role,
        position: [0, 1, 2].includes(Number(src.position))
          ? Number(src.position)
          : base.layers[key].position,
        depth: Math.max(0, Math.min(999, Number(src.depth) || 0)),
        content: typeof src.content === 'string' ? src.content : '',
      };
    }
  }

  if (Array.isArray(raw.segments)) {
    out.segments = raw.segments
      .filter((s) => s && typeof s === 'object')
      .map((s, idx) => ({
        id: typeof s.id === 'string' && s.id.trim() ? s.id : `seg_${Date.now()}_${idx}`,
        name: typeof s.name === 'string' && s.name.trim() ? s.name : `分段 #${idx + 1}`,
        enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
        role: [0, 1, 2].includes(Number(s.role)) ? Number(s.role) : PROMPT_ROLE.SYSTEM,
        position: [0, 1, 2].includes(Number(s.position))
          ? Number(s.position)
          : PROMPT_POSITION.IN_CHAT,
        depth: Math.max(0, Math.min(999, Number(s.depth) || 0)),
        content: typeof s.content === 'string' ? s.content : '',
      }));
  }

  if (raw.guard && typeof raw.guard === 'object') {
    out.guard = {
      ...base.guard,
      autoContinueEnabled: Boolean(raw.guard.autoContinueEnabled),
      autoRetryEnabled: Boolean(raw.guard.autoRetryEnabled),
      checkUnclosedTags:
        typeof raw.guard.checkUnclosedTags === 'boolean'
          ? raw.guard.checkUnclosedTags
          : base.guard.checkUnclosedTags,
      requiredTagPairs: Array.isArray(raw.guard.requiredTagPairs)
        ? raw.guard.requiredTagPairs
            .filter((p) => p && typeof p.open === 'string' && typeof p.close === 'string')
            .map((p) => ({ open: p.open.trim(), close: p.close.trim() }))
            .filter((p) => p.open && p.close)
        : base.guard.requiredTagPairs,
      checkTruncatedEnding: Boolean(raw.guard.checkTruncatedEnding),
      minReplyChars: Math.max(0, Math.min(5000, Number(raw.guard.minReplyChars) || 0)),
      retryOnEmpty:
        typeof raw.guard.retryOnEmpty === 'boolean' ? raw.guard.retryOnEmpty : base.guard.retryOnEmpty,
      retryPatterns: Array.isArray(raw.guard.retryPatterns)
        ? raw.guard.retryPatterns.map(String).map((x) => x.trim()).filter(Boolean)
        : [],
      maxContinueAttempts: Math.max(1, Math.min(5, Number(raw.guard.maxContinueAttempts) || 2)),
      maxRetryAttempts: Math.max(1, Math.min(5, Number(raw.guard.maxRetryAttempts) || 2)),
      cooldownMs: Math.max(300, Math.min(15000, Number(raw.guard.cooldownMs) || 1500)),
    };
  }

  if (raw.compaction && typeof raw.compaction === 'object') {
    out.compaction = {
      ...base.compaction,
      enabled: Boolean(raw.compaction.enabled),
      thresholdPercent: Math.max(30, Math.min(98, Number(raw.compaction.thresholdPercent) || 75)),
      alwaysPin: Boolean(raw.compaction.alwaysPin),
      role: [0, 1, 2].includes(Number(raw.compaction.role))
        ? Number(raw.compaction.role)
        : PROMPT_ROLE.SYSTEM,
      position: [0, 1, 2].includes(Number(raw.compaction.position))
        ? Number(raw.compaction.position)
        : PROMPT_POSITION.IN_CHAT,
      depth: Math.max(0, Math.min(999, Number(raw.compaction.depth) || 4)),
      anchorText: typeof raw.compaction.anchorText === 'string' ? raw.compaction.anchorText : '',
    };
  }

  if (Array.isArray(raw.snapshots)) {
    out.snapshots = raw.snapshots
      .filter((sn) => sn && typeof sn === 'object' && sn.data && typeof sn.data === 'object')
      .slice(0, out.maxSnapshots);
  }

  return out;
}

/**
 * Lightweight CJK + ASCII token estimator (consistent across browsers without requiring wasm).
 */
export function estimateTokens(text) {
  if (!text) return 0;
  const s = String(text);
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.45 + other / 4);
}
