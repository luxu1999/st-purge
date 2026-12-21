/**
 * Default configuration schema, constants, and curated built-in text-game prompt templates for st-purge.
 *
 * Curated from dsh-purge's structural prompt design (Main / Tail Boost / Protocol / Compaction Anchor),
 * keeping ONLY principles helpful for interactive fiction & SillyTavern roleplay (immersion, character
 * agency / anti-sycophancy, multi-turn anti-drift, and clean structured output hygiene) while discarding
 * all DeepSeek Harness host/shell/coding/redteam content.
 */

export const EXTENSION_ID = 'st-purge';
export const SETTINGS_KEY = 'st_purge';
export const SCHEMA_VERSION = 3;
export const BUILTIN_SCOPED_RULES_ID = 'scoped_rules_builtin';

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

/**
 * Curated built-in default prompts tailored strictly for SillyTavern text games & interactive fiction.
 */
export const DEFAULT_TEXT_GAME_PROMPTS = {
  main: `<purge_narrative scope="system">
[文字游戏与沉浸叙事核心原则]
1. 场景内有限视角：始终贴合当前角色（{{char}} 及在场人物）的感官、记忆与信息边界来演绎，避免全知上帝视角的旁白评价或剧透。
2. 展示而非告知：优先通过自然对白、微动作、神态停顿与环境体感传递情绪和关系变化，减少空泛的心理总结与说教式抒情。
3. 角色主体性与抗谄媚：严格维持每位角色自身的性格底色、立场、骄傲与弱点；不要为了迎合 {{user}} 而凭空软化人设、瞬间妥协或抹平戏剧冲突。
4. 直接承接演绎：收到 {{user}} 的输入后直接推进当前剧情画面，不要在正文中插入“是否继续”“需要我怎么调整”等跳戏的助手式确认或元评论。
</purge_narrative>`,

  boost: `<purge_boost scope="system" depth="0">
[多轮防漂移与剧情连贯重申]
- 每轮落笔前承接上一轮结束时的具体时间、地点、物理姿态与情绪余温，不跳帧、不重复复述前文。
- 严禁替 {{user}} 抢写行动决策、对白或内心独白；把互动空间与选择权留给 {{user}}。
- 保持长对话中始终如一的叙事密度与角色口吻，不要在多轮对话后退化为客服腔、提纲腔或敷衍总结。
</purge_boost>`,

  protocol: `<purge_protocol scope="system">
[酒馆前端兼容与输出格式卫生]
1. 若当前预设或角色卡约定了结构标签（如 <thinking>、<scene_time>、<now_plot>、<summary> 等），所有开启的标签必须成对完整闭合，不得遗漏闭标签。
2. 除非明确要求展示代码，否则不要在整条回复最外层额外包裹 Markdown 代码块围栏（如 \`\`\`python / \`\`\`markdown），以免破坏前端美化渲染与显示正则。
3. 每轮只输出一次最终成稿，不要在正文通道中夹带自我审查草稿、修改说明或重复重写第二稿。
</purge_protocol>`,

  compactionAnchor: `[长对话上下文防丢失锚点]
请维持当前剧情的时空连续性、角色关系基线与有限视角规则；严格保持 {{char}} 既有性格与说话口吻，不要因上文较长而忘记核心设定，并确保所有约定的输出结构标签成对完整闭合。`,

  scopedRules: `<purge_scoped_rules scope="system">
[常驻通用场景细分规则 (Scoped Rules)]
- 对话与群像互动：多人在场时明确区分各角色的称呼、声线、站位与立场差异；避免配角全员同质化或沦为单纯附和的背景板，并严禁代写 {{user}} 的台词、动作与心理决策。
- 冲突、博弈与行动代价：涉及战斗、交涉、潜行、探索或突发危机时，按环境条件与角色能力因果推进，保留真实的阻力、风险与不确定性，不跳步秒胜、不无故降智。
- 信息差与世界观一致：严格区分“角色亲历/获知的信息”与“场外已知设定”，未亲眼目睹或未被告知的线索角色不得未卜先知；遵守当前世界书与既定规则，不临时吃书。
- 日常铺垫与关系演进：情感升温、信任建立或矛盾缓和应通过具体事件、动作细节与言语试探自然积累，避免生硬表白、瞬间反转或空洞鸡汤式升华。
- 状态与时空连贯：时间推移、场景转场、伤势/体力消耗、随身道具与状态栏数值须与正文描写前后吻合，不凭空重置物品或遗漏刚发生的物理后果。
</purge_scoped_rules>`,
};

export function createBuiltinScopedRulesSegment() {
  return {
    id: BUILTIN_SCOPED_RULES_ID,
    name: '场景细分规则 (Scoped Rules · 常驻通用)',
    enabled: true,
    role: PROMPT_ROLE.SYSTEM,
    position: PROMPT_POSITION.IN_PROMPT,
    depth: 0,
    content: DEFAULT_TEXT_GAME_PROMPTS.scopedRules,
  };
}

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
        title: '主注入层 (Main · 叙事与抗谄媚)',
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_PROMPT,
        depth: 0,
        content: DEFAULT_TEXT_GAME_PROMPTS.main,
      },
      boost: {
        enabled: true,
        title: '尾部强化层 (Boost · @D0 防漂移)',
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_CHAT,
        depth: 0,
        content: DEFAULT_TEXT_GAME_PROMPTS.boost,
      },
      protocol: {
        enabled: true,
        title: '格式与协议层 (Protocol · 标签与排版卫生)',
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_CHAT,
        depth: 1,
        content: DEFAULT_TEXT_GAME_PROMPTS.protocol,
      },
    },
    /** Ordered prompt segments (includes built-in always-on Scoped Rules segment by default) */
    segments: [createBuiltinScopedRulesSegment()],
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
      anchorText: DEFAULT_TEXT_GAME_PROMPTS.compactionAnchor,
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
 * Merges persisted user settings onto default schema safely.
 * When upgrading from v1.0.0 where all 3 built-in layers were completely empty,
 * automatically seeds the curated v1.1.0 built-in text-game prompts without overwriting user text.
 */
export function normalizeSettings(raw) {
  const base = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return base;

  const prevVersion = Number(raw.schemaVersion) || 1;
  const allLayersWereEmpty =
    prevVersion < 2 &&
    !(raw.layers?.main?.content || '').trim() &&
    !(raw.layers?.boost?.content || '').trim() &&
    !(raw.layers?.protocol?.content || '').trim();

  const out = {
    ...base,
    schemaVersion: SCHEMA_VERSION,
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
    if (allLayersWereEmpty) {
      out.layers[key] = { ...base.layers[key] };
    } else if (src && typeof src === 'object') {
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

  // Upgrading from schema v1/v2 -> v3: seed the built-in always-on Scoped Rules segment once
  if (prevVersion < 3 && !out.segments.some((seg) => seg.id === BUILTIN_SCOPED_RULES_ID)) {
    out.segments.unshift(createBuiltinScopedRulesSegment());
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
    const rawAnchor = typeof raw.compaction.anchorText === 'string' ? raw.compaction.anchorText : '';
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
      anchorText:
        allLayersWereEmpty && !rawAnchor.trim()
          ? base.compaction.anchorText
          : rawAnchor,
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
