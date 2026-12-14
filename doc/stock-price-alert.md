---
date: 2026-12-14
description: 股票价格下破提醒：笔记 frontmatter 配置阈值与理由，定时评估行情并通知
status: accepted
---

# 股票价格下破提醒 — 决策记录

> 为股票笔记提供「跌破某价」的监控与提醒，配置随笔记同步。
> ✅ 构建、逻辑探针与独立审查通过；UI 交互待测试仓库人工确认（2026-12-14）

## 1. 约束

- [约束] 阈值取 `stock_alert_below`，仅有限且 > 0 生效；理由取 `stock_alert_reason`，可空 ｜ 失效条件：frontmatter 键名变更
- [约束] 触发严格为 `现价 < 阈值`；行情为 null（停牌 / 失败）绝不触发 ｜ 失效条件：改为「含等于」或按涨跌幅触发
- [约束] 监控范围为所有设了阈值的股票笔记（含未持仓自选股），同代码取首篇配置 ｜ 失效条件：改为仅监控持仓
- [约束] 每只股票每自然日最多通知一次，记录在 `priceAlertNotifyRecord`，由 `todayKey` 跨日重置 ｜ 失效条件：改为手动确认或每次提醒
- [偏好] 提醒形态为系统 Notice + 状态栏铃铛徽标，点击徽标打开清单 ｜ 适用范围：桌面端

## 2. 入口与锚点

- 启动 / 验证：`npm run build` + `node scripts/price-alert-check.mjs`（首行 `PASS|FAIL`，退出码 0/1）
- `parseAlertBelow` / `isTriggered` / `buildPriceAlertSnapshot` / `notifiedCodesFor` / `pickNewlyTriggered` / `withNotifiedCodes` — 纯逻辑（`src/utils/`）
- `collectPriceAlertConfigs` / `evaluatePriceAlerts` — frontmatter 扫描与行情评估（`src/services/`）
- `InvestmentDataStore.refresh` / `refreshPriceAlerts` / `markPriceAlertsNotified` — 快照 `priceAlerts` 与 `alerts` 变更（`src/data/`）
- `PriceAlertModal` / `PriceAlertEditModal` / `renderPriceAlertBadge` / `notifyPriceAlerts` — 清单、编辑、徽标与通知（`src/ui/`、`src/main.ts`）

## 3. 已否决的路

- 插件设置页集中配置 — 与笔记脱节，配置不随库同步，废弃。
- stock-record fence 键值属性 — 现有解析器只支持开关，中文理由含空格易错，废弃。
- 独立定时器监控 — 与状态栏全量重建互相覆盖且重复请求行情，废弃。

## 4. 已知边界

- 非交易时段的全量刷新也会评估，可能基于最近收盘价发当日通知 — 「每天最多一次」口径的取舍；要静音需加交易日门控。
- 行情有 60s 缓存，弹窗打开时主动评估也不保证秒级 — 上游 `fetchStockQuote` 缓存所致。
- 阈值设得高于现价会立即触发一次 — 用户配置的直接结果，不额外拦截。
- 清空阈值或写入非法值即退出监控，不保留历史配置 — frontmatter 是唯一事实源。
- `fundView` 与 `recentTradesModal` 忽略 `alerts` 变更 — 价格提醒只影响状态栏与提醒弹窗。
