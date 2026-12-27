import type { InvestmentToolDescriptor, InvestmentToolParameter } from './types';

/** 插件 id（与 manifest.json 一致）；API 路径与 CLI 示例的唯一前缀来源。 */
export const PLUGIN_ID = 'bs-investment-tracker';
const API = `app.plugins.plugins['${PLUGIN_ID}'].api`;
const cli = (expression: string): string => `obsidian eval "code=${expression}"`;
const asyncCall = (expression: string): string => `(async () => await ${expression})()`;

const ROWS_HINT =
	'交易行对象数组，每项 {seq?, type, date, amount?, shares?, fee?, note?, status?}；' +
	'type 可用中文别名（买入/卖出/分红 等），status 为截图原文状态列。';

/**
 * 插件对外能力的唯一清单。新增 public API 方法时同步追加一条，
 * `target/review/cli-public-api/verify.mjs` 会断言清单与 api 上的方法一一对应。
 * 带参工具的 `api` / `cli` 含 `{{param}}` 占位符，调用方按 `parameters` 替换。
 */
export const TOOL_CATALOG: readonly InvestmentToolDescriptor[] = [
	{
		name: 'tools',
		description: '获取本插件所有可调用工具的名称、简介、API 路径、参数、返回值与 CLI 示例。',
		api: `${API}.tools()`,
		signature: 'tools(): InvestmentToolDescriptor[]',
		parameters: [],
		returns: 'InvestmentToolDescriptor[]，包含 tools 自身在内的完整工具清单（返回副本）。',
		async: false,
		cli: cli(`${API}.tools()`),
	},
	{
		name: 'describeContract',
		description:
			'从插件真实常量导出笔记契约：基金/股票识别字段与标签、受管代码块与围栏属性、record 列与类型/别名、日期与 CSV 规则、fund-holding 列、价格提醒阈值规则与计算口径。',
		api: `${API}.describeContract()`,
		signature: 'describeContract(): InvestmentContract',
		parameters: [],
		returns: 'InvestmentContract 对象；与插件解析器/常量同源，替代 skill 里手抄的格式清单。',
		async: false,
		cli: cli(`${API}.describeContract()`),
	},
	{
		name: 'validateNote',
		description:
			'唯一校验入口：校验一篇笔记的识别状态与全部 fund-record / stock-record / fund-holding 块，返回逐块 FAIL/WARN、机读码与行号；path 留空时校验当前激活笔记。',
		api: `${API}.validateNote('{{path}}')`,
		signature: 'validateNote(path?: string): Promise<NoteReport>',
		parameters: [
			{
				name: 'path',
				type: 'string',
				required: false,
				description:
					'库内笔记路径，如 "investment/Invest/FundInvest/某基金.md" 或省略 .md（也接受 [[双链]]）；传空字符串表示当前激活笔记。',
			},
		],
		returns:
			'NoteReport：path/kind/identified/code/total/failed/warned/issues/blocks；不存在笔记时 issues[0].code 为 noteNotFound。',
		async: true,
		cli: cli(asyncCall(`${API}.validateNote('{{path}}')`)),
	},
	{
		name: 'listInvestmentNotes',
		description:
			'分页列出基金/股票笔记摘要（代码、名称、路径、块存在、提醒配置、重复代码 shadowed），可按类型与关键字（代码/名称/路径）过滤；非法 kind 报 INVALID_KIND。',
		api: `${API}.listInvestmentNotes('{{kind}}', '{{query}}', {{limit}}, {{offset}})`,
		signature:
			"listInvestmentNotes(kind?: 'fund' | 'stock' | '', query?: string, limit?: number, offset?: number): Promise<InvestmentNotesResult>",
		parameters: [
			{
				name: 'kind',
				type: 'string',
				required: false,
				description: "'fund' 或 'stock'；省略或空字符串返回两类全部笔记。",
			},
			{
				name: 'query',
				type: 'string',
				required: false,
				description: '按代码、名称或路径的不区分大小写子串过滤；省略或空串不过滤。',
			},
			{
				name: 'limit',
				type: 'number',
				required: false,
				description: '每页条数，默认 100，范围 1~500。',
			},
			{
				name: 'offset',
				type: 'number',
				required: false,
				description: '跳过的条数，默认 0。',
			},
		],
		returns:
			'InvestmentNotesResult：{ok, total, returned, offset, limit, truncated, notes[], error?}；notes 基金在前、股票在后，组内按中文名称升序；重复代码的后续笔记 shadowed=true。',
		async: true,
		cli: cli(asyncCall(`${API}.listInvestmentNotes('{{kind}}', '{{query}}', {{limit}}, {{offset}})`)),
	},
	{
		name: 'getPortfolio',
		description:
			'按分区读取插件数据中枢当前快照，默认只返回 overview + pendingRecords + failedFunds；可用 sections 逗号列表按需追加 cards/stocks/priceAlerts/signals/recentTrades。只读，不触发写盘或网络刷新。',
		api: `${API}.getPortfolio('{{sections}}')`,
		signature: 'getPortfolio(sections?: string): PortfolioReport',
		parameters: [
			{
				name: 'sections',
				type: 'string',
				required: false,
				description:
					"逗号分隔分区列表，默认 'overview,pendingRecords,failedFunds'；可选 overview,cards,stocks,pendingRecords,failedFunds,priceAlerts,signals,recentTrades。",
			},
		],
		returns:
			'PortfolioReport：{change, tradingDay, sections, ready, updatedAt, 请求的分区字段..., error?}；未请求的分区字段不出现；ready=false 表示数据中枢尚未产出快照。',
		async: false,
		cli: cli(`${API}.getPortfolio('{{sections}}')`),
	},
	{
		name: 'listTradeRecords',
		description:
			'查询单只基金/股票笔记在指定日期范围内的交易记录（闭区间，按日期升序）；支持 limit/offset 分页，只返回目标笔记的记录，避免把全库记录拉进上下文。',
		api: `${API}.listTradeRecords('{{notePath}}', '{{from}}', '{{to}}', {{limit}}, {{offset}})`,
		signature:
			'listTradeRecords(notePath: string, from?: string, to?: string, limit?: number, offset?: number): Promise<TradeQueryResult>',
		parameters: [
			{
				name: 'notePath',
				type: 'string',
				required: true,
				description: '目标基金/股票笔记的库内路径（可省略 .md，也接受 [[双链]]）。',
			},
			{
				name: 'from',
				type: 'string',
				required: false,
				description: '起始日期 YYYY-MM-DD（含当天）；省略或空字符串表示不限起始。',
			},
			{
				name: 'to',
				type: 'string',
				required: false,
				description: '结束日期 YYYY-MM-DD（含当天）；省略或空字符串表示不限结束。',
			},
			{
				name: 'limit',
				type: 'number',
				required: false,
				description: `每页条数，默认 ${200}，范围 1~500。`,
			},
			{
				name: 'offset',
				type: 'number',
				required: false,
				description: '跳过的条数，默认 0；配合 total/truncated 翻页。',
			},
		],
		returns:
			'TradeQueryResult：{ok, notePath, kind, code, name, from, to, total, returned, offset, limit, truncated, records[], error?}；records 每项含 line/type/date/amount/shares/fee/note（未填写的金额/份额/手续费为 null）。',
		async: true,
		cli: cli(
			asyncCall(`${API}.listTradeRecords('{{notePath}}', '{{from}}', '{{to}}', {{limit}}, {{offset}})`),
		),
	},
	{
		name: 'planRecordImport',
		description:
			'只读导入规划：把截图提取的交易行按状态拦截、类型/日期/字段校验、去重与冲突、锚点分组算出 toAdd/skipped/blocked/conflicts/insertionGroups；不修改笔记。',
		api: `${API}.planRecordImport('{{notePath}}', {{rows}})`,
		signature: 'planRecordImport(notePath: string, rows: ImportRowInput[]): Promise<ImportPlan>',
		parameters: [
			{
				name: 'notePath',
				type: 'string',
				required: true,
				description: '目标基金/股票笔记的库内路径（可省略 .md，也接受 [[双链]]）。',
			},
			{
				name: 'rows',
				type: 'object',
				required: true,
				description: ROWS_HINT,
			},
		],
		returns:
			'ImportPlan：toAdd/skipped/blocked/conflicts/warnings/insertionGroups/summary 与 planHash（传给 applyRecordImport 绑定确认状态）；块缺失或未闭合时 error.code 为 NO_RECORD_BLOCK / BLOCK_NOT_CLOSED。',
		async: true,
		cli: cli(asyncCall(`${API}.planRecordImport('{{notePath}}', {{rows}})`)),
	},
	{
		name: 'applyRecordImport',
		description:
			'写入记录块：按与 planRecordImport 相同的规则重新规划后把 toAdd 追加进第一个同类 record 块；可用 expectedPlanHash 绑定确认时的规划，不一致返回 PLAN_CHANGED；冲突默认拒绝，显式 allowConflicts=true 时把同日同金额异类型行按已确认独立交易写入。',
		api: `${API}.applyRecordImport('{{notePath}}', {{rows}}, '{{expectedPlanHash}}', {{allowConflicts}})`,
		signature:
			'applyRecordImport(notePath: string, rows: ImportRowInput[], expectedPlanHash?: string, allowConflicts?: boolean): Promise<ImportApplyResult>',
		parameters: [
			{
				name: 'notePath',
				type: 'string',
				required: true,
				description: '目标基金/股票笔记的库内路径（可省略 .md，也接受 [[双链]]）。',
			},
			{
				name: 'rows',
				type: 'object',
				required: true,
				description: ROWS_HINT,
			},
			{
				name: 'expectedPlanHash',
				type: 'string',
				required: false,
				description: 'planRecordImport 返回的 planHash；传入后若笔记或 rows 在确认后变化，拒绝写入并返回 PLAN_CHANGED。',
			},
			{
				name: 'allowConflicts',
				type: 'boolean',
				required: false,
				description: '默认 false；仅在用户确认同日同金额异类型确为独立交易后传 true。',
			},
		],
		returns:
			'ImportApplyResult：{ok, written, error?, plan}；重复调用 written=0（幂等）；冲突未确认时 ok=false、error.code=CONFLICTS_UNRESOLVED；指纹不符时 error.code=PLAN_CHANGED。',
		async: true,
		cli: cli(
			asyncCall(
				`${API}.applyRecordImport('{{notePath}}', {{rows}}, '{{expectedPlanHash}}', {{allowConflicts}})`,
			),
		),
	},
	{
		name: 'setStockPriceAlert',
		description:
			'设置或清除股票笔记的价格下破提醒：只改该笔记 frontmatter 的 stock_alert_below / stock_alert_reason；below 传有限正数设置，传 null 清除。',
		api: `${API}.setStockPriceAlert('{{notePath}}', {{below}}, '{{reason}}')`,
		signature:
			'setStockPriceAlert(notePath: string, below: number | null, reason?: string): Promise<PriceAlertUpdateResult>',
		parameters: [
			{
				name: 'notePath',
				type: 'string',
				required: true,
				description: '目标股票笔记的库内路径（可省略 .md，也接受 [[双链]]）。',
			},
			{
				name: 'below',
				type: 'number',
				required: true,
				description: '提醒阈值，必须是有限正数（现价严格小于该值触发）；传 null 表示清除提醒。',
			},
			{
				name: 'reason',
				type: 'string',
				required: false,
				description: '设定该价格的理由（可空；清除提醒时忽略）。',
			},
		],
		returns:
			'PriceAlertUpdateResult：{ok, filePath, code, alertBelow, alertReason, error?}；非股票笔记/阈值非法/笔记不存在/写失败时 ok=false 且 error.code 为 NOT_STOCK_NOTE / INVALID_THRESHOLD / NOTE_NOT_FOUND / WRITE_FAILED。',
		async: true,
		cli: cli(asyncCall(`${API}.setStockPriceAlert('{{notePath}}', {{below}}, '{{reason}}')`)),
	},
	{
		name: 'createInvestmentNote',
		description:
			'新建基金/股票笔记：校验代码、拒绝同代码重复笔记、目录按 folderPath → 设置默认目录 → FOLDER_REQUIRED，目录必须已存在；正文由插件模板生成（正确 frontmatter、标签、一级标题与空记录块）。',
		api: `${API}.createInvestmentNote('{{kind}}', '{{code}}', '{{name}}', '{{folderPath}}')`,
		signature:
			"createInvestmentNote(kind: 'fund' | 'stock', code: string, name?: string, folderPath?: string): Promise<NoteCreateResult>",
		parameters: [
			{
				name: 'kind',
				type: 'string',
				required: true,
				description: "'fund' 或 'stock'。",
			},
			{
				name: 'code',
				type: 'string',
				required: true,
				description: '基金为 1~6 位数字（自动补齐 6 位）；股票为 1~16 位字母/数字/点，如 600519 或 sh600519。',
			},
			{
				name: 'name',
				type: 'string',
				required: false,
				description: '笔记标题与文件名主体；省略或空则用 code。非法文件名字符会转空格。',
			},
			{
				name: 'folderPath',
				type: 'string',
				required: false,
				description: '库内目标目录（相对路径）；传 "/" 表示库根；省略时用插件设置里对应默认目录。目录必须已存在。',
			},
		],
		returns:
			'NoteCreateResult：{ok, kind, code, name, filePath, folder, error?}；错误码 INVALID_KIND / INVALID_CODE / FOLDER_REQUIRED / INVALID_FOLDER / FOLDER_NOT_FOUND / DUPLICATE_CODE（带 existingPath）/ WRITE_FAILED。',
		async: true,
		cli: cli(
			asyncCall(`${API}.createInvestmentNote('{{kind}}', '{{code}}', '{{name}}', '{{folderPath}}')`),
		),
	},
	{
		name: 'writeHoldingRows',
		description:
			'整体替换基金笔记的 fund-holding 块（block 不存在时在文末追加）：代码取 6 位、自动去重校验、比例与当前持仓布尔化，按插件格式写入注释+表头+行；任一行非法则整批不写；rows 为空必须显式 clear=true 才清空。',
		api: `${API}.writeHoldingRows('{{notePath}}', {{rows}}, {{clear}})`,
		signature:
			'writeHoldingRows(notePath: string, rows: HoldingRowInput[], clear?: boolean): Promise<HoldingWriteResult>',
		parameters: [
			{
				name: 'notePath',
				type: 'string',
				required: true,
				description: '基金笔记的库内路径（可省略 .md，也接受 [[双链]]）。',
			},
			{
				name: 'rows',
				type: 'object',
				required: true,
				description:
					'要保留的全部持仓行数组，每项 {code, name?, ratio?, active?}；' +
					'code 取数字后 6 位；ratio 为占净值比（非负数字或留空）；active 默认 true，false 写入「否」仅存档。',
			},
			{
				name: 'clear',
				type: 'boolean',
				required: false,
				description: '默认 false；仅当 rows 为空且确认清空整个 fund-holding 块时传 true，否则返回 EMPTY_ROWS。',
			},
		],
		returns:
			'HoldingWriteResult：{ok, filePath, rows, count, error?, rowErrors?}；错误码 NOTE_NOT_FOUND / NOT_FUND_NOTE / BLOCK_NOT_CLOSED / EMPTY_ROWS / INVALID_ROWS（带 rowErrors）/ WRITE_FAILED。',
		async: true,
		cli: cli(asyncCall(`${API}.writeHoldingRows('{{notePath}}', {{rows}}, {{clear}})`)),
	},
	{
		name: 'getHoldingRows',
		description: '读取基金笔记当前 fund-holding 块的全部持仓行（与 writeHoldingRows 的整块替换配合，避免只凭记忆删行或丢行）。',
		api: `${API}.getHoldingRows('{{notePath}}')`,
		signature: 'getHoldingRows(notePath: string): Promise<HoldingRowsResult>',
		parameters: [
			{
				name: 'notePath',
				type: 'string',
				required: true,
				description: '基金笔记的库内路径（可省略 .md，也接受 [[双链]]）。',
			},
		],
		returns:
			'HoldingRowsResult：{ok, notePath, code, name, blockFound, rows[], count, error?}；无块时 ok=true、blockFound=false、rows=[]；块未闭合报 BLOCK_NOT_CLOSED。',
		async: true,
		cli: cli(asyncCall(`${API}.getHoldingRows('{{notePath}}')`)),
	},
	{
		name: 'validateVaultNotes',
		description:
			'全库校验所有基金/股票笔记：汇总 FAIL/WARN 总数与有问题的笔记报告，并列出重复代码（同代码多篇笔记，仅首篇参与统计）。',
		api: `${API}.validateVaultNotes()`,
		signature: 'validateVaultNotes(): Promise<VaultValidationReport>',
		parameters: [],
		returns:
			'VaultValidationReport：{totalNotes, failedNotes, warnedNotes, failed, warned, duplicateCodes, notes}；notes 仅含存在 FAIL/WARN 的 NoteReport。',
		async: true,
		cli: cli(asyncCall(`${API}.validateVaultNotes()`)),
	},
];

/** 返回清单副本，避免外部代码修改内部定义。 */
export function getToolCatalog(): InvestmentToolDescriptor[] {
	return TOOL_CATALOG.map((tool) => ({
		...tool,
		parameters: tool.parameters.map((parameter: InvestmentToolParameter) => ({ ...parameter })),
	}));
}
