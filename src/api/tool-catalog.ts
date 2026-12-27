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
			'列出库内全部基金/股票笔记（含代码、名称、路径、是否有记录块/持仓块、价格提醒配置与被首篇遮蔽标记），用于按代码或名称匹配笔记。',
		api: `${API}.listInvestmentNotes('{{kind}}')`,
		signature: "listInvestmentNotes(kind?: 'fund' | 'stock'): Promise<InvestmentNoteSummary[]>",
		parameters: [
			{
				name: 'kind',
				type: 'string',
				required: false,
				description: "'fund' 或 'stock'；省略或空字符串返回两类全部笔记。",
			},
		],
		returns: 'InvestmentNoteSummary[]，基金在前、股票在后，组内按中文名称升序；重复代码的后续笔记 shadowed=true。',
		async: true,
		cli: cli(asyncCall(`${API}.listInvestmentNotes('{{kind}}')`)),
	},
	{
		name: 'getPortfolio',
		description:
			'读取插件数据中枢当前快照：组合总览、基金卡片、股票卡片、待确认记录、加载失败基金、价格提醒、买卖信号与近 90 天操作；只读，不触发写盘或网络刷新。',
		api: `${API}.getPortfolio()`,
		signature: 'getPortfolio(): PortfolioReport',
		parameters: [],
		returns: 'PortfolioReport；含 overview/cards/stocks/pendingRecords/failedFunds/priceAlerts/signals/recentTrades/tradingDay 的 JSON 副本。',
		async: false,
		cli: cli(`${API}.getPortfolio()`),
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
			'ImportPlan：toAdd/skipped/blocked/conflicts/warnings/insertionGroups/summary；块缺失或未闭合时 error.code 为 NO_RECORD_BLOCK / BLOCK_NOT_CLOSED。',
		async: true,
		cli: cli(asyncCall(`${API}.planRecordImport('{{notePath}}', {{rows}})`)),
	},
	{
		name: 'applyRecordImport',
		description:
			'写入记录块：先按与 planRecordImport 相同的规则重新规划，再把 toAdd 追加进第一个同类 record 块；只改块内行，保留围栏属性与块外内容，幂等；存在冲突时拒绝写入。',
		api: `${API}.applyRecordImport('{{notePath}}', {{rows}})`,
		signature: 'applyRecordImport(notePath: string, rows: ImportRowInput[]): Promise<ImportApplyResult>',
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
			'ImportApplyResult：{ok, written, error?, plan}；重复调用 written=0（幂等）；冲突时 ok=false、error.code=CONFLICTS_UNRESOLVED。',
		async: true,
		cli: cli(asyncCall(`${API}.applyRecordImport('{{notePath}}', {{rows}})`)),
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
			'整体替换基金笔记的 fund-holding 块（block 不存在时在文末追加）：代码取 6 位、自动去重校验、比例与当前持仓布尔化，按插件格式写入注释+表头+行；任一行非法则整批不写。',
		api: `${API}.writeHoldingRows('{{notePath}}', {{rows}})`,
		signature: 'writeHoldingRows(notePath: string, rows: HoldingRowInput[]): Promise<HoldingWriteResult>',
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
		],
		returns:
			'HoldingWriteResult：{ok, filePath, rows, count, error?, rowErrors?}；错误码 NOTE_NOT_FOUND / NOT_FUND_NOTE / BLOCK_NOT_CLOSED / INVALID_ROWS（带 rowErrors）/ WRITE_FAILED。',
		async: true,
		cli: cli(asyncCall(`${API}.writeHoldingRows('{{notePath}}', {{rows}})`)),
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
