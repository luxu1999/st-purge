import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BUILTIN_SCOPED_RULES_ID,
  createDefaultSettings,
  normalizeSettings,
  PROMPT_POSITION,
  PROMPT_ROLE,
} from '../src/defaults.js';
import { evaluateScopePolicy } from '../src/policy.js';
import { PurgeInjector } from '../src/injector.js';
import { analyzeAssistantMessage, ContinueRetryGuard } from '../src/guard.js';
import { evaluateCompactionState } from '../src/compaction.js';
import {
  createSnapshot,
  rollbackToSnapshot,
  exportSettingsBundle,
  importSettingsBundle,
} from '../src/snapshots.js';
import { runSelfCheck, formatDiagnosticText } from '../src/diagnostics.js';

test('4-level scope policy honors enabled, session exclusion, allowlist, and exclude modes', () => {
  const s = createDefaultSettings();
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P1' }).allowed, true);

  s.enabled = false;
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P1' }).allowed, false);

  s.enabled = true;
  s.excludeSessions = ['c1'];
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P1' }).allowed, false);
  assert.equal(evaluateScopePolicy(s, { chatId: 'c2', presetName: 'P1' }).allowed, true);

  s.excludeSessions = [];
  s.presetMode = 'allowlist';
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P1' }).allowed, false);
  s.includePresets = ['P1'];
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P1' }).allowed, true);
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P2' }).allowed, false);

  s.presetMode = 'exclude';
  s.excludePresets = ['P2'];
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P2' }).allowed, false);
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: '' }).allowed, false);
  assert.equal(evaluateScopePolicy(s, { chatId: 'c1', presetName: 'P1' }).allowed, true);
});

test('PurgeInjector syncs active layers, segments, compaction anchor, and cleans stale slots', () => {
  const s = createDefaultSettings();
  s.layers.main.enabled = true;
  s.layers.main.content = 'Keep style crisp for {{char}}.';
  s.layers.boost.enabled = true;
  s.layers.boost.content = 'End every scene cleanly.';
  s.layers.protocol.enabled = false;
  s.segments.push({
    id: 's1',
    name: 'Scene Rule',
    enabled: true,
    role: PROMPT_ROLE.SYSTEM,
    position: PROMPT_POSITION.BEFORE_PROMPT,
    depth: 0,
    content: 'Honor POV strictly.',
  });
  s.compaction.enabled = true;
  s.compaction.alwaysPin = true;
  s.compaction.anchorText = 'Pinned continuity anchor.';

  const calls = new Map();
  const mockCtx = {
    chatId: 'chat-1',
    chat: [{ is_user: false, mes: 'hello' }],
    maxContext: 8192,
    substituteParams: (txt) => txt.replace(/\{\{char\}\}/g, 'Elara'),
    setExtensionPrompt: (key, value, pos, depth, _scan, role) => {
      if (!value) calls.delete(key);
      else calls.set(key, { value, pos, depth, role });
    },
  };

  const inj = new PurgeInjector();
  const report = inj.sync(s, mockCtx, 'PresetA');
  assert.equal(report.activeCount, 5);
  assert.equal(calls.size, 5);
  assert.equal(calls.get(`st_purge_seg_${BUILTIN_SCOPED_RULES_ID}`).pos, PROMPT_POSITION.IN_PROMPT);
  assert.equal(calls.get('st_purge_seg_s1').pos, PROMPT_POSITION.BEFORE_PROMPT);
  assert.equal(report.entries.find((e) => e.id === 'main').expandedText, 'Keep style crisp for Elara.');

  // Disabling master switch must clear all previously registered slots
  s.enabled = false;
  const reportOff = inj.sync(s, mockCtx, 'PresetA');
  assert.equal(reportOff.activeCount, 0);
  assert.equal(calls.size, 0);
});

test('ContinueRetryGuard detects unclosed tags, empty/error replies, and respects manual stop', async () => {
  const cfg = createDefaultSettings().guard;
  cfg.autoContinueEnabled = true;
  cfg.autoRetryEnabled = true;
  cfg.retryPatterns = ['upstream timeout'];

  const unclosed = analyzeAssistantMessage('<now_plot>故事刚开始，但突然断流', cfg);
  assert.equal(unclosed.action, 'continue');

  const closed = analyzeAssistantMessage('<now_plot>故事完整结束。</now_plot>', cfg);
  assert.equal(closed.action, 'none');

  const empty = analyzeAssistantMessage('   ', cfg);
  assert.equal(empty.action, 'retry');

  const errHit = analyzeAssistantMessage('Error: upstream timeout while streaming', cfg);
  assert.equal(errHit.action, 'retry');

  // Guard runtime cancellation on manual stop
  const guard = new ContinueRetryGuard();
  const triggered = [];
  const settings = createDefaultSettings();
  settings.guard.autoContinueEnabled = true;
  settings.guard.cooldownMs = 50;
  guard.onGenerationStopped();
  guard.handleGenerationCompleted({
    settings,
    scopeAllowed: true,
    ctx: { chatId: 'c1', chat: [{ is_user: false, mes: '<now_plot>cut off' }] },
    triggerGenerate: (m) => triggered.push(m),
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(triggered.length, 0);
});

test('Compaction Guard evaluates CJK/ASCII context usage and triggers above threshold', () => {
  const s = createDefaultSettings();
  s.compaction.enabled = true;
  s.compaction.thresholdPercent = 50;
  s.compaction.anchorText = 'Pinned rule';

  const bigTurn = '一二三四五六七八九十'.repeat(400); // 4000 CJK chars ~ 5800 tokens
  const res = evaluateCompactionState(s, {
    maxContext: 8192,
    chat: [{ is_user: false, mes: bigTurn }],
  });
  assert.equal(res.overThreshold, true);
  assert.equal(res.shouldPin, true);
  assert.ok(res.usagePercent >= 50);
});

test('Snapshots, safe pre-rollback auto-backup, and JSON backup import/export roundtrip', async () => {
  const s = createDefaultSettings();
  s.layers.main.content = 'Version 1 prompt';
  const { entry: snap1 } = await createSnapshot(s, 'V1 baseline', 'manual');
  assert.ok(snap1.hash.length >= 8);

  s.layers.main.content = 'Version 2 mutated';
  await rollbackToSnapshot(s, snap1.id);
  assert.equal(s.layers.main.content, 'Version 1 prompt');
  assert.equal(s.snapshots.length, 2); // V1 + pre-rollback auto snapshot

  const exported = exportSettingsBundle(s);
  const fresh = normalizeSettings(null);
  await importSettingsBundle(fresh, exported);
  assert.equal(fresh.layers.main.content, 'Version 1 prompt');
});

test('Self-check diagnostics summarizes checks and formats text report', () => {
  const s = createDefaultSettings();
  const inj = new PurgeInjector();
  const mockCtx = {
    chatId: 'c1',
    chat: [],
    setExtensionPrompt: () => {},
    eventSource: { on: () => {} },
    Generate: () => {},
  };
  inj.sync(s, mockCtx, 'Starlight');
  const diag = runSelfCheck({
    settings: s,
    ctx: mockCtx,
    injector: inj,
    guard: new ContinueRetryGuard(),
    presetName: 'Starlight',
    availablePresets: ['Starlight'],
  });
  assert.equal(diag.summary.fail, 0);
  const txt = formatDiagnosticText(diag);
  assert.ok(txt.includes('st-purge 诊断自检报告'));
  assert.ok(txt.includes('Starlight'));
});

test('v1.0.0 empty settings automatically receive curated text-game defaults on upgrade while custom text is preserved', () => {
  const legacyEmpty = {
    schemaVersion: 1,
    enabled: true,
    layers: {
      main: { enabled: true, content: '' },
      boost: { enabled: false, content: '' },
      protocol: { enabled: false, content: '' },
    },
    compaction: { enabled: false, anchorText: '' },
  };
  const upgraded = normalizeSettings(legacyEmpty);
  assert.equal(upgraded.schemaVersion, 3);
  assert.ok(upgraded.layers.main.content.includes('文字游戏与沉浸叙事核心原则'));
  assert.ok(upgraded.layers.boost.content.includes('多轮防漂移'));
  assert.ok(upgraded.layers.protocol.content.includes('输出格式卫生'));
  assert.ok(upgraded.compaction.anchorText.includes('长对话上下文防丢失锚点'));
  assert.ok(upgraded.segments.some((seg) => seg.id === BUILTIN_SCOPED_RULES_ID && seg.enabled));

  // Existing user with custom prompt must NOT be overwritten
  const legacyCustom = {
    schemaVersion: 1,
    enabled: true,
    layers: {
      main: { enabled: true, content: 'My custom prompt' },
      boost: { enabled: false, content: '' },
      protocol: { enabled: false, content: '' },
    },
  };
  const kept = normalizeSettings(legacyCustom);
  assert.equal(kept.layers.main.content, 'My custom prompt');
  assert.equal(kept.layers.boost.enabled, false);
  assert.ok(kept.segments.some((seg) => seg.id === BUILTIN_SCOPED_RULES_ID));

  // v1.1.x (schema v2) user upgrading to v1.2.0 receives Scoped Rules while keeping custom segments
  const v2User = {
    schemaVersion: 2,
    enabled: true,
    layers: createDefaultSettings().layers,
    segments: [
      {
        id: 'my_custom_seg',
        name: 'My Custom',
        enabled: true,
        role: PROMPT_ROLE.SYSTEM,
        position: PROMPT_POSITION.IN_CHAT,
        depth: 2,
        content: 'Keep custom segment intact',
      },
    ],
  };
  const migratedV3 = normalizeSettings(v2User);
  assert.equal(migratedV3.schemaVersion, 3);
  assert.equal(migratedV3.segments.length, 2);
  assert.equal(migratedV3.segments[0].id, BUILTIN_SCOPED_RULES_ID);
  assert.equal(migratedV3.segments[1].id, 'my_custom_seg');

  // schema v3 user who intentionally removed Scoped Rules must NOT have it re-added
  const v3Deleted = normalizeSettings({
    schemaVersion: 3,
    enabled: true,
    layers: createDefaultSettings().layers,
    segments: [],
  });
  assert.equal(v3Deleted.segments.length, 0);
});
