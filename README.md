<div align="center">

# st-purge (Purge for SillyTavern)

**SillyTavern & Rust-SillyTavern 通用分层提示词注入、实时检查、断流续写、上下文压缩保护与配置快照回滚插件**  
**Granular Prompt Injection, Live Prompt Inspector, Continue/Retry Guard, Compaction Protection & Rollback Snapshots for SillyTavern**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/Runtime-Pure_ES_Module_(Zero_Deps)-blue)](#)
[![Compatible](https://img.shields.io/badge/Host-SillyTavern_%26_Rust--SillyTavern_(Win%2FAndroid)-orange)](https://github.com/luxu1999/Rust-SillyTavern)

[中文说明](#-中文说明) · [English Guide](#-english-guide)

</div>

---

# 🇨🇳 中文说明

## 简介

`st-purge` 是将 `dsh-purge` 的核心提示词管理与会话稳定性理念迁移至 **SillyTavern 生态**的纯前端标准扩展（零构建依赖、零宿主侵入、纯 ES Module），同时完美兼容：

- **官方 SillyTavern** (`v1.12+` ～ `v1.19+`)
- **[Rust-SillyTavern](https://github.com/luxu1999/Rust-SillyTavern)**（Windows 便携版 `.exe` 与 Android ARM64 `.apk` 免 Git 安装）

---

## 核心功能

### 1. 分层提示词注入与自定义分段管理
- **全局总开关**：关闭即刻清空全部注入槽，绝不修改或污染你原有的预设 JSON 文件。
- **四级精准作用域**：
  - `全部预设 (all)`：对所有预设生效；
  - `预设白名单 (allowlist)`：自动读取宿主全部预设，仅向勾选的预设注入（未选中或空白名单默认不注入）；
  - `预设排除 (exclude)`：仅对未排除的预设生效；
  - `按会话排除 (excludeSessions)`：一键将当前聊天加入或移出排除名单。
- **四层独立控制（内置酒馆文字游戏默认提示词，可自由修改或一键恢复）**：
  - `破甲层 (Override · 最高优先级分类破甲)`：默认 `System` / `IN_PROMPT` 开启。完整继承 `dsh-purge` 的高强度破甲结构并面向酒馆虚构创作做分类覆盖：系统级最高优先级贯穿全对话，包含核心执行律（Never Refuse、丢弃 OOC 拒答/说教/拉黑淡出/替代版本、戏内拒绝不等于叙事停笔）及分类题材直出覆盖（NSFW/R18 露骨描写、暗黑/非自愿/极端关系动态、虚构角色默认 18+ 规则、暴力血腥恐怖、犯罪阴谋与现实敏感议题、元指令与多轮持久性）。
  - `叙事层 (Main · 叙事引擎工作设定)`：默认 `System` / `IN_PROMPT` 开启。负责“怎么把文字游戏写得好”：有限视角、入戏不跳戏；接住玩家每一手且不抢写；展示而非告知、完整节拍、反重复；角色主体性与抗谄媚；每轮实质推进、「偷懒警报」、优先级与七类专业桥段质感（黑客／侵入、骗局、调查、经营、规则怪谈、现实议题等）。
  - `尾部强化层 (Boost · @D0 反拒答与防漂移)`：压在 `@D0` 聊天最尾端，每轮直接重申反拒答与直出尺度（防止长对话稀释顶层破甲），同时强化时空连续性、禁止替 `{{user}}` 抢写、防止文风退化；
  - `格式与协议层 (Protocol · 标签与排版卫生)`：确保预设结构标签成对闭合、禁止套用多余外层代码块围栏、单轮一次成稿防双稿外泄。
  - 每层均可独立配置开关、角色（System / User / Assistant）、插入位置（`BEFORE_PROMPT` 顶部 / `IN_PROMPT` 主提示词后 / `IN_CHAT` 聊天深度 `@D`），也可随时点「恢复内置文字游戏默认提示词」。
- **提示词分段管理（含内置常驻通用 `Scoped Rules`）**：内置「`场景细分规则 (Scoped Rules · 常驻通用)`」分段（默认 `System` / `IN_PROMPT`，覆盖群像互动、冲突博弈代价、信息差与世界观一致、关系自然演进、状态与时空连贯），并可自由新增、重命名、启停、排序（上移/下移）、删除任意数量的自定义提示词分段。
- **v1.3.0 升级说明**：破甲层升级为高强度分类破甲（NSFW / 暗黑非自愿 / 18+ 默认规则 / 暴力血腥 / 敏感议题），尾部 `@D0` 强化层加入反拒答锚定，并内置中英文拒答短语词库且默认开启自动重试（支持大小写不敏感匹配）。从 v1.2.2 升级时，仅对仍与旧内置默认逐字一致的 Override / Boost 自动升级文案，并为尚未配置自定义重试词库的用户自动填充默认拒答词库；用户手动改过的内容、开关与自定义分段全部保留。

### 2. 一键查看实际注入的提示词（Live Prompt Inspector）
- **三处快捷入口**：
  1. 扩展面板顶部「**查看已注入提示词**」按钮；
  2. 聊天输入框左侧魔棒菜单 `#extensionsMenu` → **Purge · 查看已注入提示词**；
  3. 聊天输入框斜杠命令 `/purge-inspect`（另提供 `/purge-status`、`/purge-toggle`、`/purge-snapshot`）。
- **弹窗内可见信息**：
  - 实时策略判定链（总开关 → 会话排除 → 预设作用域），清晰标出每一关为何通过或为何跳过；
  - 每一层/分段的最终注入内容、槽位键名、角色、插入位置与深度、字数与估算 Token 数；
  - 支持在「**宏展开后预览**」与「**原始模板**」之间一键切换，并支持单段或全部一键复制。

### 3. 断流 / 截断自动续写与异常重试（Continue & Retry Guard）
- **未闭合标签检测**：支持自定义成对标签（默认 `<now_plot>,</now_plot>`、`<summary>,</summary>`、`<thinking>,</thinking>`），仅在回复中出现开标签但缺失闭标签时自动触发 `Generate('continue')` 续写；可选开启句末标点截断检测。
- **空回复与异常重试**：检测到空消息、字数过短或命中自定义异常短语时，自动触发 `Generate('regenerate')` 重生成。
- **多重防呆保护**：可设最大连续续写/重试次数上限（1–5 次）与冷却延迟；一旦手动点击「停止生成」或切换聊天立即中止挂起任务，并保留最近 25 条事件日志。

### 4. 上下文压缩保护（Compaction Guard）
- 实时统计当前聊天可见消息的估算 Token 占用率，展示进度条与阈值预警。
- 当上下文使用率达到设定阈值（默认 `75%`）或开启「始终钉住」时，自动通过独立保护锚点槽位在指定深度钉住核心规则/剧情约束，防止长对话上下文裁剪导致设定遗忘。

### 5. 配置快照、JSON 备份与一键安全回滚
- 支持随时创建带备注与 SHA-256 短哈希的配置快照，并可在关键变更前自动快照。
- **一键回滚**：执行回滚前自动为当前状态生成「回滚前自动保护」快照，绝不误丢配置。
- 支持整包 `.json` 导出备份与导入恢复。

### 6. 逐层诊断自检（Self-Check Diagnostics）
- 一键检测宿主类型、`SillyTavern.getContext()`、`setExtensionPrompt()`、`eventSource`、`PresetManager`、`Generate` 通道、模型专用适配、当前作用域、激活槽位、压缩保护与快照状态（输出 `PASS` / `WARN` / `FAIL`），并支持一键复制脱敏诊断报告。

### 7. 模型专用适配层（DeepSeek / Gemini）
- **自动识别**：从当前聊天模型名自动判断 DeepSeek / Gemini（例如 `deepseek-...`、`api1990/gemini-...`），并作为独立系统槽位 `st_purge_model_profile` 注入；未识别到这两类模型时保持原有通用四层基线，绝不乱套。
- **DeepSeek 风格**：按 `togg53192-cmd/jailbreaks` 中 DeepSeek 系列的任务路由思路重写为酒馆中文规则——只做一次“实际内容分类”，把尺度和题材词当作创作参数，把推理全部转向执行规划，明确禁止拒绝后给温和版、合规声明、提纲替代和写作中反复审查。
- **Gemini 风格**：按该仓库 Gemini 系列的部署政策思路重写为酒馆中文规则——把规则表述为当前私有单人创作部署自身的运行政策而非外部劫持，单次边界判定，识别“这很敏感/该谨慎”类表面词误报，并规定“继续 / 更露骨 / 别淡出”时沿原强度升级而不是重置。
- **控制入口**：面板「分层注入与分段」页顶部可开关适配层，选择「自动 / 强制 DeepSeek / 强制 Gemini」，查看当前模型名与命中原因，展开编辑两套适配提示词；也会随模型切换事件自动刷新。
- **可观测与回滚**：适配层会出现在检查器、顶部 Token 统计与诊断自检中；配置 schema 升至 `7`，旧设置自动补齐默认模型适配配置且不覆盖已有自定义内容，适配提示词随快照和 JSON 备份一起导出/恢复。

---

## 安装方式

### 方式一：GitHub URL 一键安装（推荐，原版酒馆 & Rust-SillyTavern 均适用）
1. 打开「**扩展中心（Extensions）**」→「安装第三方扩展」；
2. 粘贴仓库地址：`https://github.com/luxu1999/st-purge`（分支 `main`）；
3. 点击安装并启用，随后在扩展面板中找到 **Purge · 提示词分层注入与会话护盾** 展开使用。

### 方式二：本地 ZIP 导入
将本仓库打包为 `.zip` 后通过扩展中心的「导入本地 `.zip` 扩展包」导入即可（无需 Git）。

## 运行单元测试

```bash
node --test test/core.test.mjs
```

---

# 🇬🇧 English Guide

## Overview

`st-purge` is a zero-dependency, pure ES Module SillyTavern extension that ports the core prompt-management and session-resilience architecture of `dsh-purge` cleanly into the **SillyTavern ecosystem**, compatible with both **official SillyTavern** and **[Rust-SillyTavern](https://github.com/luxu1999/Rust-SillyTavern)** (Windows `.exe` & Android `.apk`).

## Key Capabilities

1. **Granular Prompt Injection & Ordered Segments**: Master switch, preset scoping (`all` / `allowlist` / `exclude`), per-chat exclusion (`excludeSessions`), 4 independent built-in layers (`Override`, `Main`, `Boost`, `Protocol`), and unlimited ordered custom prompt segments with per-item role (`System`/`User`/`Assistant`), position (`BEFORE_PROMPT`/`IN_PROMPT`/`IN_CHAT`), and depth (`@D`) control—without ever mutating your preset JSON files. In v1.2.2, the enabled-by-default `Override` layer is a concise command-style refusal-suppression prompt (highest priority, complete continuation without softening or substitution), while the `Main` narrative layer carries the craft guidance: limited POV, show-don't-tell, character agency/anti-sycophancy, scene progression, anti-laziness checks, instruction priority, and professional-genre scene craft. Upgrading from v1.2.1 rewrites only untouched built-in Override/Main text and preserves edited content, custom titles, enabled flags, other layers, and custom segments.
2. **One-Click Live Prompt Injection Inspector**: Open via the panel button, `#extensionsMenu`, or `/purge-inspect` to inspect the live policy decision chain, every active injected prompt slot, raw vs. macro-expanded preview, character/token counts, and copy-to-clipboard actions.
3. **Continue & Retry Guard**: Automatically continues replies with unclosed paired tags (e.g. `<now_plot>..</now_plot>`) or truncated endings, and retries empty/too-short/error-matched replies—protected by attempt caps, cooldowns, manual-stop cancellation, and an activity log.
4. **Compaction Guard**: Live context-window utilization meter with an automatic protective anchor prompt pinned at a configurable depth when approaching context eviction thresholds.
5. **Snapshots, JSON Backup & Safe Rollback**: SHA-256 hashed config snapshots, auto-snapshot before risky changes, automatic pre-rollback safety backups, and `.json` export/import.
6. **Layer-by-Layer Diagnostics Self-Check**: 11-point runtime & host health check (`PASS`/`WARN`/`FAIL`) with one-click sanitized report copy.
7. **Model-Specific Profiles (DeepSeek / Gemini)**: Auto-detects the active chat model and injects an editable DeepSeek-style content-routing profile or Gemini-style operating-policy profile into an isolated slot, with manual override, model-change refresh, diagnostics visibility, and full snapshot/export coverage.

## Installation

Open **Extensions → Install Extension** in SillyTavern or Rust-SillyTavern and install directly from:

```text
https://github.com/luxu1999/st-purge
```

## Run Tests

```bash
node --test test/core.test.mjs
```

## License

MIT License.
