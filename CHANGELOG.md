# 更新记录 / Changelog

## [v1.3.2] - 2027-01-01

### 🐛 修复与联动 / Fixed & Improved
- **与 `Continuity Guard v1.6.0+` 协同让权，严格保证主+副最多 2 次模型调用（`src/guard.js`）**：
  - 当检测到 `Continuity Guard` 已开启拒答重写（第 2 次 `generateRaw` 审校调用直接接管拒答重写）时，`st-purge` 自动让权并停止发起额外的 `Generate('regenerate')` 自动重试，彻底杜绝两个插件并发抢写与 3~6 次重复模型调用；未安装 `Continuity Guard` 时依然完全独立工作。
  - 修复短拒答关键词判定顺序（先匹配拒答词库再判断最小字数）并严格跳过 `impersonate` 代写模式。

---

## [v1.3.1] - 2026-12-29

### ✨ 改进 / Improved
- **适配大上下文按次中转站（`src/compaction.js`）**：将压缩保护监控在宿主未提供 `maxContext` 时的默认回退上限由 `32,768` tokens 放宽至 **`128,000` tokens**，避免在 200K+ 大上下文模型上过早误报接近上下文阈值。

---

## [v1.3.0] - 2026-12-21
- 完善 `st-purge` 破甲层 / 叙事层 / 尾部防漂移 / 协议层 / Scoped Rules 分层提示词注入、断流续写与拒答重试护盾、快照回滚与诊断自检。
