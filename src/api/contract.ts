import { RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG } from '../types';
import { FUND_RECORD_ATTRS } from '../utils/blockAttrs';
import {
	ALERT_BELOW_FIELD,
	ALERT_REASON_FIELD,
	FUND_CODE_ALIAS_FIELD,
	FUND_CODE_FIELD,
	STOCK_CODE_ALIAS_FIELD,
	STOCK_CODE_FIELD,
	STOCK_TAG,
	TAG,
} from '../utils/frontmatter';
import { HOLDING_ACTIVE_VALUES, HOLDING_BLOCK_LANG, HOLDING_HEADER } from '../utils/holdingBlock';
import { RECORD_TYPES } from '../utils/recordParser';
import {
	CANCELLED_STATUS,
	PENDING_STATUS,
	RECORD_TYPE_ALIASES,
} from '../services/recordImport';
import type { InvestmentContract } from './types';

/** 由插件真实常量拼装的笔记契约；修改常量后此处自动跟随，不在 API 层另抄一份。 */
export function buildContract(
	pluginId: string,
	settings?: { fundFolder?: string; stockFolder?: string },
): InvestmentContract {
	const holdingColumns = HOLDING_HEADER.split(',');
	return {
		pluginId,
		noteIdentification: {
			fund: {
				codeField: FUND_CODE_FIELD,
				codeAliasField: FUND_CODE_ALIAS_FIELD,
				tag: TAG,
				codeRule: '代码去掉非数字后左补 0 至 6 位；缺代码或缺标签都不识别',
			},
			stock: {
				codeField: STOCK_CODE_FIELD,
				codeAliasField: STOCK_CODE_ALIAS_FIELD,
				tag: STOCK_TAG,
				codeRule: '代码只 trim，不补位；支持 600519 / sh600519 等写法；缺代码或缺标签都不识别',
			},
			duplicateCodeRule:
				'同一代码存在多篇笔记时按 vault 文件遍历顺序只统计首篇，其余不参与汇总与提醒',
			blocks: {
				fundRecord: RECORD_BLOCK_LANG,
				stockRecord: STOCK_RECORD_BLOCK_LANG,
				holding: HOLDING_BLOCK_LANG,
			},
		},
		blockAttrs: FUND_RECORD_ATTRS.map((attr) => ({
			name: attr.name,
			desc: attr.desc,
			appliesTo: RECORD_BLOCK_LANG,
			matching: '围栏行空白分隔、大小写不敏感；未识别属性在块顶告警',
		})),
		record: {
			columns: ['type', 'date', 'amount', 'shares', 'fee', 'note'],
			types: [...RECORD_TYPES],
			typeAliases: { ...RECORD_TYPE_ALIASES },
			dateRule:
				'交易日期必须为合法 YYYY-MM-DD；解析时容忍 1 位月/日并归一化（如 2026-7-8 → 2026-07-08）；拒绝 / . 分隔与 8 位紧凑写法',
			commentRule: '空行与 # 开头的行忽略；块内不写表头或 Markdown 表格',
			csvRule: '按 CSV 解析；备注含逗号时整格用双引号包起；写入时由插件自动引用转义',
			missingRules: {
				fundBuy: '买入金额、份额至少填一项，缺的一项按记录日或其后最近净值推导；无净值则待确认',
				fundSell: '卖出必须填份额（金额可空，按净值推导）；仅填金额不会减少持仓',
				stock: '股票无净值推导：买入金额与数量都必需，卖出必须有数量；分红只填金额',
				dividend: '分红只填金额，份额与手续费可空；分红不改变持有份额',
				fee: '手续费可空；按资金流处理：买入计入成本，卖出与分红冲减回款',
			},
			multipleBlocksRule:
				'多个同类 record 块都会渲染，但加仓/编辑/删除/导入写回只作用于第一个块',
			importPlannerRules: {
				cancelledStatusKeywords: [...CANCELLED_STATUS],
				pendingStatusKeywords: [...PENDING_STATUS],
				duplicateKey: '归一化后的（日期, 金额）；金额为空时用（日期, 份额）；份额/手续费/备注不参与',
				order: '先状态拦截 → 类型/日期/字段校验 → 与既有记录去重或冲突 → 输入内去重',
			},
		},
		holding: {
			columns: holdingColumns,
			headerLine: HOLDING_HEADER,
			activeValues: [...HOLDING_ACTIVE_VALUES],
			rules: [
				'该块不渲染成表格，由插件读取；不要改成 Markdown 表格',
				'第 4 列写 是（或 y/yes/true/1）才视为当前持仓；写出第 4 列后留空或其他值均判否；只写 2~3 列默认是',
				'代码取数字后 6 位；重复代码只保留首行；表头行与 # 注释会被跳过',
			],
		},
		noteCreation: {
			fundFolder: settings?.fundFolder ?? '',
			stockFolder: settings?.stockFolder ?? '',
			folderRule:
				'createInvestmentNote 目录优先级：folderPath（非空）→ 设置里该类型默认目录 → FOLDER_REQUIRED；显式传 "/" 表示库根；目录必须已存在，不自动创建',
			codeRule:
				'基金代码须为 1~6 位数字并自动补齐 6 位；股票代码须为 1~16 位字母/数字/点；同类型同代码已存在笔记时拒绝创建',
			filenameRule:
				'文件名主体取 name（未传或为空回退 code），非法字符 [\\\\/:*?"<>|] 转空格并压缩空白；重名自动追加 " 2"、" 3"…',
		},
		priceAlert: {
			belowField: ALERT_BELOW_FIELD,
			reasonField: ALERT_REASON_FIELD,
			thresholdRule: '必须是有限正数；留空或非法即退出监控',
			triggerRule: '现价严格小于阈值才触发；停牌或无行情不触发',
			oncePerDayRule: `${ALERT_BELOW_FIELD} 来自股票笔记 frontmatter；每只股票每自然日最多通知一次`,
		},
		calc: {
			pending: '待确认记录不计入持仓与收益；总资产没变时先查此类记录',
			totalProfit: '总收益 = 持仓市值 − 净投入 + 累计分红；手续费按资金流计入成本或冲减回款',
			totalProfitRate: '总收益率分母为累计买入金额（含买入手续费），不用净投入',
			annualized: '基金年化用 XIRR；股票不计入年化与今日盈亏',
			unpricedStocks: '行情不可得的股票不计为 0，也不计入资产与收益，而是点名「N 只股票无行情，未纳入统计」',
			persistence: '记录只存在笔记本地；净值与行情只用于计算，不会写回记录',
		},
		rules: {
			fundRecord:
				'由插件渲染为可编辑表格并计算持仓/收益；每行一条 CSV，类型为 buy/sell/dividend，日期 YYYY-MM-DD，缺净值行显示待确认',
			stockRecord:
				'由插件渲染并汇总股票持仓与收益；每行类型同基金，金额与数量都要填；有卖出或分红时额外展示总收益卡',
			holding: '手动补充基金持仓，供估值/持仓分析读取；按当前持仓标记过滤',
			priceAlert: `在股票笔记 frontmatter 写 ${ALERT_BELOW_FIELD} 与 ${ALERT_REASON_FIELD}；修改后由插件监控并在跌破时通知`,
		},
	};
}
