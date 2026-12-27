/** 工具参数描述，供外部 Agent 自发现调用约定。 */
export interface InvestmentToolParameter {
	name: string;
	type: 'string' | 'number' | 'boolean' | 'object';
	required: boolean;
	description: string;
}

/**
 * 单个可调用能力的自描述信息。字段与 moyu-mode / content-extra-render 的 8 字段约定一致；
 * 带参工具的 `api` / `cli` 用 `{{name}}` 占位，调用方按 `parameters` 替换。
 */
export interface InvestmentToolDescriptor {
	name: string;
	description: string;
	api: string;
	signature: string;
	parameters: InvestmentToolParameter[];
	returns: string;
	async: boolean;
	cli: string;
}

/** 由插件真实常量派生的笔记契约，替代 skill 中手抄的格式清单。 */
export interface InvestmentContract {
	pluginId: string;
	noteIdentification: {
		fund: { codeField: string; codeAliasField: string; tag: string; codeRule: string };
		stock: { codeField: string; codeAliasField: string; tag: string; codeRule: string };
		duplicateCodeRule: string;
		blocks: { fundRecord: string; stockRecord: string; holding: string };
	};
	blockAttrs: { name: string; desc: string; appliesTo: string; matching: string }[];
	record: {
		columns: string[];
		types: string[];
		typeAliases: Record<string, string>;
		dateRule: string;
		commentRule: string;
		csvRule: string;
		missingRules: Record<string, string>;
		multipleBlocksRule: string;
		importPlannerRules: {
			cancelledStatusKeywords: string[];
			pendingStatusKeywords: string[];
			duplicateKey: string;
			order: string;
		};
	};
	holding: {
		columns: string[];
		headerLine: string;
		activeValues: string[];
		rules: string[];
	};
	noteCreation: {
		fundFolder: string;
		stockFolder: string;
		folderRule: string;
		codeRule: string;
		filenameRule: string;
	};
	priceAlert: {
		belowField: string;
		reasonField: string;
		thresholdRule: string;
		triggerRule: string;
		oncePerDayRule: string;
	};
	calc: Record<string, string>;
	rules: {
		fundRecord: string;
		stockRecord: string;
		holding: string;
		priceAlert: string;
	};
}

export type IssueSeverity = 'FAIL' | 'WARN';

export interface BlockIssue {
	severity: IssueSeverity;
	/** 稳定机读码，便于 Agent 分支处理。 */
	code: string;
	message: string;
	/** 1 基行号（笔记内绝对行号）。 */
	line?: number;
	/** 补充定位信息，如 unparsed 行的原因。 */
	detail?: string;
}

export interface BlockReport {
	language: string;
	info: string;
	/** 围栏起始行（1 基）。 */
	line: number;
	ok: boolean;
	issues: BlockIssue[];
	recordCount?: number;
	holdingRows?: number;
}

/** 单篇笔记的校验报告。 */
export interface NoteReport {
	path: string;
	kind: 'fund' | 'stock' | 'unknown';
	identified: boolean;
	code: string | null;
	total: number;
	failed: number;
	warned: number;
	issues: BlockIssue[];
	blocks: BlockReport[];
}

export interface InvestmentNoteSummary {
	kind: 'fund' | 'stock';
	code: string;
	name: string;
	filePath: string;
	hasRecordBlock: boolean;
	hasHoldingBlock: boolean;
	alertBelow: number | null;
	alertReason: string;
	/** 同一代码已有更靠前的笔记时，该笔记被统计链路忽略。 */
	shadowed: boolean;
}

export interface PriceAlertUpdateResult {
	ok: boolean;
	filePath: string;
	code: string | null;
	/** 写入成功后的阈值；清除提醒时为 null */
	alertBelow: number | null;
	/** 写入成功后的提醒理由；清除提醒或未写理由时为空串 */
	alertReason: string;
	error?: {
		code: 'NOTE_NOT_FOUND' | 'NOT_STOCK_NOTE' | 'INVALID_THRESHOLD' | 'WRITE_FAILED';
		message: string;
	};
}

export interface InvestmentNotesResult {
	ok: boolean;
	/** 过滤后、分页前的总数 */
	total: number;
	returned: number;
	offset: number;
	limit: number;
	truncated: boolean;
	notes: InvestmentNoteSummary[];
	error?: { code: 'INVALID_KIND' | 'INVALID_LIMIT'; message: string };
}

export type PortfolioSection =
	| 'overview'
	| 'cards'
	| 'stocks'
	| 'pendingRecords'
	| 'failedFunds'
	| 'priceAlerts'
	| 'signals'
	| 'recentTrades';

export interface PortfolioReport {
	change: string;
	tradingDay: boolean;
	/** 本次实际返回的分区（按请求顺序去重） */
	sections: PortfolioSection[];
	/** 数据中枢是否已产出过快照 */
	ready: boolean;
	/** 最近一次快照生成时间（ISO 8601）；未就绪为 null */
	updatedAt: string | null;
	overview?: import('../services/portfolioOverview').PortfolioOverview;
	cards?: import('../services/portfolioOverview').FundCard[];
	stocks?: import('../services/stockPortfolio').StockCard[];
	pendingRecords?: import('../services/pendingRecords').PendingRecordSummary;
	failedFunds?: import('../services/fundAnalysis').FundLoadFailure[];
	priceAlerts?: import('../utils/priceAlertCalc').PriceAlertSnapshot;
	signals?: import('../services/signalAlerts').SignalItem[];
	recentTrades?: import('../services/todayTrades').TodayTrade[];
	error?: string;
}
