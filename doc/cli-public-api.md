---
date: 2026-12-27
description: 投资插件 obsidian eval 公共 API（tools 自发现、契约、校验、组合快照、导入规划、建笔记、持仓块与受限写回），并收敛 obsidian-note skill 重复规则
status: accepted
---

# CLI 公共 API 与 Skill 能力内化 — 决策记录

> 为外部 Agent 提供与插件同源的查询、校验、建笔记与写入通道，避免 skill 手抄规则与脚本漂移。
> ✅ 已验收（2026-12-27）

## 1. 约束

- [约束] 对外能力只通过 `app.plugins.plugins['bs-investment-tracker'].api` 暴露，`api.tools()` 返回 13 个 8 字段描述符清单，新增方法必须同步 `TOOL_CATALOG` ｜ 失效条件：公共 API 破坏性改名
- [约束] 写操作仅限四个方法：`applyRecordImport` 只插首个 record 块内行（用 `planHash` 绑定确认状态，冲突须显式 `allowConflicts=true`）；`setStockPriceAlert` 只写股票 frontmatter 两个提醒字段；`createInvestmentNote` 只新建笔记（目录优先级 folderPath → 设置默认目录 → `FOLDER_REQUIRED`，目录必须存在、不自动创建）；`writeHoldingRows` 只整体替换 `fund-holding` 块、先全行校验、空数组需显式 `clear=true` ｜ 失效条件：需要写其他块、设置或其他文件
- [约束] 契约、校验、建笔记与写回必须复用现有模块（`parseRecordSource`、`serializeTransaction`、`parseFenceAttrs`、`parseHoldingSource`、`serializeHoldingRows`、`applyPriceAlertFrontmatter`、`buildInvestmentNoteContent`），禁止在 API 层另抄常量或模板 ｜ 失效条件：相应模块改名或重建
- [约束] 导入规划顺序固定：状态拦截（撤销/失败不入库，未确认仅告警）→ 类型别名/日期/字段校验 → 与既有记录去重或冲突 → 输入内去重 ｜ 失效条件：用户显式修改状态词表或主键
- [偏好] `getPortfolio` 默认只返回 overview/pendingRecords/failedFunds，明细与近期操作由 `sections` 按需索取；`listInvestmentNotes`/`listTradeRecords` 均分页并报 `INVALID_KIND`/`INVALID_LIMIT` ｜ 适用范围：控制 Agent 上下文占用

## 2. 入口与锚点

- 启动 / 验证：`npm run build && npm run lint && node target/review/cli-public-api/verify.mjs`；证据包在 `target/review/cli-public-api/`
- `createPublicApi` / `TOOL_CATALOG` / `buildContract` / `validateNoteContent` / `validateVaultNotes` — API 装配、清单、契约与校验（`src/api/`）
- `planRecordImportContent` / `applyImportPlanToContent` / `queryTradeRecords` — 导入规划、块内插入与单标的日期范围交易查询（`src/services/`）
- `createInvestmentNoteInVault` / `writeHoldingRowsInVault` / `readHoldingRowsForNote` — 新建笔记、持仓块读写（`src/services/`）
- `applyPriceAlertFrontmatter` / `writeHoldingRows` / `InvestmentPlugin.api` — 共享写入口与挂载点（`src/utils/`、`src/`）

## 3. 已否决的路

- 继续在 obsidian-note 的 `fund-trade-import` 里维护 `plan_trades.py` 的独立 CSV/日期/去重/锚点实现 — 与插件解析器口径漂移（已出现 `2026-7-8` 拒录、备注逗号被替换），由 `planRecordImport` 取代。
- 首版暴露依赖网络请求的净值/K线/指标分析工具 — CLI 变重且离线验证需网络桩，暂不做。
- 四个白名单写入之外的写入（其他块、设置或任意文件）、建笔记时自动创建目录 — 与授权边界冲突，不提供。

## 4. 已知边界

- `obsidian eval` 需 Obsidian 1.12+ 且用户开启 CLI；无沙箱、权限等同插件；按当前工作目录匹配 vault，须 `cd` 到目标仓库根目录。
- 基金/股票默认目录设置默认空：未配置且未传 `folderPath` 时 `createInvestmentNote` 报 `FOLDER_REQUIRED`；设置页在 1.13+ 用文件夹控件，旧版回退文本框。
- `listTradeRecords` 日期范围闭区间、按日期升序，默认 `limit=200`（上限 500）、`offset=0`；只解析笔记原文返回填写值（空/0 为 null），不联网解析净值。
- 混合换行的笔记写回时按笔记是否含 CRLF 统一为 CRLF 或 LF；纯 CRLF 与纯 LF 逐字保留，混合换行会归一。
- 反事实对照使用 `target/review/cli-public-api/legacy-plan_trades.py` 固定夹具（源自已删除的旧 skill 脚本），不再依赖 obsidian-note 仓库路径。
