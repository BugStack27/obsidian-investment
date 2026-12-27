// Comprehensive verification entry for the investment plugin public CLI API.
// Usage: node target/review/cli-public-api/verify.mjs
// First line is PASS|FAIL; full log goes to verify-full.log.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const logDir = path.dirname(fileURLToPath(import.meta.url));
const lines = [];
let failed = null;
let checks = 0;
const log = (text) => lines.push(text);
const finish = () => {
	const summary = failed ? `FAIL: ${failed}` : `PASS (${checks} checks)`;
	fs.writeFileSync(path.join(logDir, 'verify-full.log'), `${summary}\n${lines.join('\n')}\n`, 'utf8');
	console.log(summary);
	for (const line of lines) console.log(line);
	if (failed) process.exitCode = 1;
};
const check = async (name, fn = () => {}) => {
	try {
		await fn();
		checks++;
		log(`OK ${name}`);
	} catch (e) {
		failed = `${name}: ${e instanceof Error ? e.message : String(e)}`;
		throw e;
	}
};

const OBSIDIAN_STUB = `
export class TFile {
  constructor(path, extension = 'md') {
    this.path = path;
    this.extension = extension;
    this.basename = path.split('/').pop().replace(/\\.[^.]+$/, '');
  }
}
export class TAbstractFile {}
export class TFolder {
  constructor(path) { this.path = path; }
}
globalThis.__TFolder = TFolder;
export class App {}
export function requestUrl() { throw new Error('network disabled in verify'); }
export class Notice {}
export function setIcon() {}
globalThis.__TFile = TFile;
`;

const FUND_NOTE_PATH = 'investment/Invest/FundInvest/测试基金.md';
const STOCK_NOTE_PATH = 'investment/Invest/StockInvest/测试股票.md';

function fence(lang, body) {
	return ['```' + lang, ...body, '```'].join('\n');
}

const files = new Map();
const frontmatter = new Map();
let activePath = FUND_NOTE_PATH;

function putNote(p, fm, parts) {
	files.set(p, parts.join('\n'));
	frontmatter.set(p, fm);
}

function makeApp() {
	const TFile = globalThis.__TFile;
	const TFolder = globalThis.__TFolder;
	const folders = new Set([
		'investment',
		'investment/Invest',
		'investment/Invest/FundInvest',
		'investment/Invest/StockInvest',
	]);
	const getFile = (p) => (files.has(p) ? new TFile(p, p.split('.').pop() ?? 'md') : null);
	return {
		workspace: { getActiveFile: () => getFile(activePath) },
		vault: {
			getRoot: () => new TFolder(''),
			getAbstractFileByPath: (p) => {
				if (files.has(p)) return getFile(p);
				if (folders.has(p)) return new TFolder(p);
				return null;
			},
			getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith('.md')).map(getFile),
			cachedRead: async (file) => files.get(file.path),
			create: async (p, content) => {
				files.set(p, content);
				const fm = {};
				const block = content.match(/^---\n([\s\S]*?)\n---/);
				if (block) {
					const fund = block[1].match(/^fund_code:\s*"?([^"\n]+)"?$/m);
					const stock = block[1].match(/^stock_code:\s*"?([^"\n]+)"?$/m);
					const tag = block[1].match(/tags:\s*\n\s*-\s*(.+)$/m);
					if (fund) fm.fund_code = fund[1].trim();
					if (stock) fm.stock_code = stock[1].trim();
					if (tag) fm.tags = [tag[1].trim()];
				}
				frontmatter.set(p, fm);
				return getFile(p);
			},
			process: async (file, fn) => {
				const next = fn(files.get(file.path));
				files.set(file.path, next);
			},
		},
		metadataCache: {
			getFileCache: (file) => ({ frontmatter: frontmatter.get(file.path) }),
		},
		fileManager: {
			processFrontMatter: async (file, fn) => {
				const fm = frontmatter.get(file.path) ?? {};
				fn(fm);
				frontmatter.set(file.path, fm);
			},
		},
	};
}

try {
	const obsidianStub = {
		name: 'obsidian-stub',
		setup(b) {
			b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }));
			b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: OBSIDIAN_STUB, loader: 'js' }));
		},
	};
	const bundled = await build({
		stdin: {
			contents: `
export { createPublicApi } from './src/api/public-api.ts';
export { TOOL_CATALOG, getToolCatalog, PLUGIN_ID } from './src/api/tool-catalog.ts';
export { validateNoteContent } from './src/api/validation.ts';
export {
  planRecordImportContent,
  applyImportPlanToContent,
  RECORD_TYPE_ALIASES,
  CANCELLED_STATUS,
  PENDING_STATUS,
} from './src/services/recordImport.ts';
export { TAG, STOCK_TAG, FUND_CODE_FIELD, STOCK_CODE_FIELD, ALERT_BELOW_FIELD, ALERT_REASON_FIELD } from './src/utils/frontmatter.ts';
export { FUND_RECORD_ATTRS, ATTR_SKIP_TRADE_NOTIFY } from './src/utils/blockAttrs.ts';
export { HOLDING_HEADER, HOLDING_ACTIVE_VALUES } from './src/utils/holdingBlock.ts';
export { RECORD_TYPES } from './src/utils/recordParser.ts';
export { RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG } from './src/types.ts';
`,
			resolveDir: root,
			sourcefile: 'probe-entry.ts',
			loader: 'ts',
		},
		bundle: true,
		format: 'esm',
		platform: 'node',
		write: false,
		plugins: [obsidianStub],
	});
	const mod = await import(
		`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
	);
	const {
		createPublicApi,
		TOOL_CATALOG,
		PLUGIN_ID,
		validateNoteContent,
		planRecordImportContent,
		applyImportPlanToContent,
		RECORD_TYPE_ALIASES,
		CANCELLED_STATUS,
		PENDING_STATUS,
		TAG,
		STOCK_TAG,
		FUND_CODE_FIELD,
		STOCK_CODE_FIELD,
		ALERT_BELOW_FIELD,
		ALERT_REASON_FIELD,
		FUND_RECORD_ATTRS,
		ATTR_SKIP_TRADE_NOTIFY,
		HOLDING_HEADER,
		HOLDING_ACTIVE_VALUES,
		RECORD_TYPES,
		RECORD_BLOCK_LANG,
		STOCK_RECORD_BLOCK_LANG,
	} = mod;

	// ---------------------------------------------------------------- fixtures
	const fundNoteContent = [
		'---',
		`${FUND_CODE_FIELD}: "020274"`,
		'tags:',
		`  - ${TAG}`,
		'---',
		'',
		'# 测试基金',
		'',
		fence('fund-record skipTradeNotify', [
			'# 每行一条：type,date,金额[,份额][,手续费][,备注]',
			'buy,2026-11-05,100,50,,旧备注',
			'',
			'sell,2026-11-10,,20,,',
		]),
		'',
		fence('fund-holding', ['# 手动持仓', '编码,名称,比例,当前持仓', '600487,亨通光电,8.2,是', '600522,中天科技']),
		'',
	].join('\n');
	putNote(
		FUND_NOTE_PATH,
		{ fund_code: '020274', tags: ['fund-investment'] },
		[fundNoteContent],
	);
	putNote(
		'fund/dup/测试基金-副本.md',
		{ fund_code: '20274', tags: ['fund-investment'] },
		['---', '# 测试基金副本', fence(RECORD_BLOCK_LANG, ['buy,2026-11-05,100'])],
	);
	putNote(
		STOCK_NOTE_PATH,
		{ stock_code: '600519', tags: 'stock-investment', stock_alert_below: 12.5, stock_alert_reason: '跌破年线' },
		['---', '# 贵州茅台', '', fence(STOCK_RECORD_BLOCK_LANG, ['buy,2026-07-02,1800,300,5.02', 'sell,2026-11-25,800,100']), ''],
	);
	putNote(
		'stock/alert-bad.md',
		{ stock_code: '000001', tags: ['stock-investment'], stock_alert_below: -1 },
		['---', '# 无效提醒', ''],
	);
	putNote('notes/plain.md', { tags: ['misc'] }, ['# 普通笔记', '']);
	activePath = FUND_NOTE_PATH;

	const app = makeApp();
	const host = {
		app,
		manifest: { id: PLUGIN_ID },
		settings: {
			fundFolder: 'investment/Invest/FundInvest',
			stockFolder: 'investment/Invest/StockInvest',
		},
		store: {
			snapshot: {
				change: 'full',
				tradingDay: true,
				overview: { totalAssets: 1234.5, totalProfit: 12.3, fundCount: 1, stockCount: 1 },
				cards: [{ code: '020274', name: '测试基金', holdAmount: 1000, holdShares: 10, signal: null, sparkline: [1, 2] }],
				stocks: [{ code: '600519', name: '贵州茅台', holdAmount: 234.5, holdShares: 1 }],
				pendingRecords: { total: 1, funds: [{ code: '020274', count: 1 }] },
				failedFunds: [],
				priceAlerts: { items: [{ code: '600519', below: 12.5, triggered: false }], monitoredCount: 1, triggeredCount: 0, quoteFailedCount: 0 },
				signals: [{ code: '020274', type: 'buy' }],
				recentTrades: [{ date: '2026-11-25', code: '600519', type: 'sell' }],
			},
		},
	};
	const api = createPublicApi(host);

	// 1. tools() catalog parity & self-discovery contract.
	await check('tools() 自发现清单完整且与 public API 方法一一对应', () => {
		const tools = api.tools();
		assert.equal(tools.length, TOOL_CATALOG.length);
		const apiMethods = Object.keys(api).filter((key) => typeof api[key] === 'function');
		assert.deepEqual(tools.map((t) => t.name).sort(), apiMethods.sort());
		assert.deepEqual(
			tools.map((t) => t.name),
			[
				'tools',
				'describeContract',
				'validateNote',
				'listInvestmentNotes',
				'getPortfolio',
				'planRecordImport',
				'applyRecordImport',
				'setStockPriceAlert',
				'createInvestmentNote',
				'writeHoldingRows',
				'validateVaultNotes',
			],
		);
		for (const tool of tools) {
			const fields = ['name', 'description', 'api', 'signature', 'parameters', 'returns', 'async', 'cli'];
			assert.deepEqual(Object.keys(tool).sort(), fields.sort(), `${tool.name} 字段不符`);
			assert.ok(tool.description.length > 0 && tool.returns.length > 0);
			assert.ok(tool.api.includes(`app.plugins.plugins['bs-investment-tracker'].api.${tool.name}`));
			assert.ok(tool.signature.startsWith(`${tool.name}(`));
			assert.equal(typeof tool.async, 'boolean');
			assert.ok(tool.cli.startsWith('obsidian eval "code='));
			assert.doesNotMatch(tool.cli, /\$/, `${tool.name} CLI 含 PowerShell 会展开的 $`);
			const placeholders = [...tool.api.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
			const names = tool.parameters.map((p) => p.name);
			assert.deepEqual(placeholders.sort(), names.sort(), `${tool.name} 占位符与参数列表不一致`);
			assert.equal(tool.cli.includes('{{'), tool.api.includes('{{'));
		}
		const first = api.tools()[0];
		first.parameters.push({ name: 'x', type: 'string', required: false, description: 'probe' });
		assert.equal(api.tools()[0].parameters.length, first.parameters.length - 1, 'tools() 应返回副本');
		log(`TOOLS: ${tools.map((t) => t.name).join(', ')}`);
	});

	// 2. Contract derived from real constants.
	await check('describeContract() 与插件真实常量/解析器一致', () => {
		const c = api.describeContract();
		assert.equal(c.pluginId, 'bs-investment-tracker');
		assert.equal(c.noteIdentification.fund.codeField, FUND_CODE_FIELD);
		assert.equal(c.noteIdentification.fund.tag, TAG);
		assert.equal(c.noteIdentification.stock.codeField, STOCK_CODE_FIELD);
		assert.equal(c.noteIdentification.stock.tag, STOCK_TAG);
		assert.equal(c.noteIdentification.blocks.fundRecord, RECORD_BLOCK_LANG);
		assert.equal(c.noteIdentification.blocks.stockRecord, STOCK_RECORD_BLOCK_LANG);
		assert.deepEqual(c.record.types, [...RECORD_TYPES]);
		assert.deepEqual(c.record.typeAliases, RECORD_TYPE_ALIASES);
		assert.deepEqual(c.record.importPlannerRules.cancelledStatusKeywords, [...CANCELLED_STATUS]);
		assert.deepEqual(c.record.importPlannerRules.pendingStatusKeywords, [...PENDING_STATUS]);
		assert.deepEqual(c.blockAttrs.map((a) => a.name), FUND_RECORD_ATTRS.map((a) => a.name));
		assert.ok(c.blockAttrs.some((a) => a.name === ATTR_SKIP_TRADE_NOTIFY));
		assert.equal(c.holding.headerLine, HOLDING_HEADER);
		assert.deepEqual(c.holding.columns, HOLDING_HEADER.split(','));
		assert.deepEqual(c.holding.activeValues, [...HOLDING_ACTIVE_VALUES]);
		assert.equal(c.priceAlert.belowField, ALERT_BELOW_FIELD);
		assert.equal(c.priceAlert.reasonField, ALERT_REASON_FIELD);
		assert.equal(c.noteCreation.fundFolder, 'investment/Invest/FundInvest');
		assert.equal(c.noteCreation.stockFolder, 'investment/Invest/StockInvest');
		assert.ok(c.noteCreation.folderRule.length > 0 && c.noteCreation.codeRule.length > 0);
		for (const key of ['pending', 'totalProfit', 'totalProfitRate', 'annualized', 'unpricedStocks', 'persistence']) {
			assert.ok(c.calc[key]?.length > 0, `calc.${key} 缺失`);
		}
		// 日期口径与真实解析器一致：1 位月日归一化通过、/ 分隔判失败
		const okReport = validateNoteContent(
			'x.md',
			fence(RECORD_BLOCK_LANG, ['buy,2026-7-8,100']),
			{ fund_code: '020274', tags: [TAG] },
		);
		assert.equal(okReport.failed, 0);
		assert.equal(okReport.blocks[0].recordCount, 1);
		const badReport = validateNoteContent(
			'x.md',
			fence(RECORD_BLOCK_LANG, ['buy,2026/7/8,100']),
			{ fund_code: '020274', tags: [TAG] },
		);
		assert.equal(badReport.failed, 1);
		assert.equal(badReport.blocks[0].issues[0].code, 'recordLine');
	});

	// 3. validateNote across valid/broken notes.
	await check('validateNote() 识别、逐块校验与机读码正确', async () => {
		const good = await api.validateNote(FUND_NOTE_PATH.replace(/\.md$/, ''));
		assert.equal(good.kind, 'fund');
		assert.equal(good.identified, true);
		assert.equal(good.code, '020274');
		assert.equal(good.failed, 0);
		assert.equal(good.warned, 0);
		assert.equal(good.total, 2);
		assert.equal(good.blocks[0].recordCount, 2);
		assert.equal(good.blocks[1].holdingRows, 2);

		const badPath = 'fund/bad.md';
		const badContent = [
			'---',
			'# 坏基金',
			fence('fund-record skipNotfiy', ['buy,2026/7/8,100', 'sell,2026-13-01,,10', 'buy,2026-11-05,1']),
			'',
			fence('fund-record', ['buy,2026-11-06,100']),
			'',
			fence('fund-holding', ['ABC,坏行', '600487,甲,1,', '600487,乙,2,是', '600522,丙,3,否']),
			'',
			'```fund-holding',
			'600000,未闭合',
		].join('\n');
		putNote(badPath, { fund_code: '000001', tags: [TAG] }, [badContent]);
		const bad = await api.validateNote(badPath);
		assert.equal(bad.kind, 'fund');
		assert.equal(bad.failed > 0, true);
		const all = [...bad.issues, ...bad.blocks.flatMap((b) => b.issues)];
		const codes = all.map((i) => i.code);
		assert.ok(codes.includes('unknownBlockAttr'), '缺少 unknownBlockAttr');
		assert.ok(codes.includes('multiRecordBlock'), '缺少 multiRecordBlock');
		assert.ok(codes.includes('recordLine'), '缺少 recordLine');
		assert.ok(codes.includes('unclosedBlock'), '缺少 unclosedBlock');
		assert.ok(codes.includes('holdingRowSkipped'), '缺少 holdingRowSkipped');
		assert.ok(codes.includes('holdingDuplicateCode'), '缺少 holdingDuplicateCode');
		assert.ok(codes.includes('holdingInactive'), '缺少 holdingInactive');
		const recordBlock = bad.blocks[0];
		assert.equal(recordBlock.ok, false);
		assert.equal(recordBlock.recordCount, 1, '坏日期行应被解析器丢弃');
		// 行号：开围栏第 3 行，首条内容行第 4 行
		const lineIssues = recordBlock.issues.filter((i) => i.code === 'recordLine').map((i) => i.line);
		assert.deepEqual(lineIssues, [4, 5]);

		const unknown = await api.validateNote('notes/plain.md');
		assert.equal(unknown.kind, 'unknown');
		assert.equal(unknown.identified, false);
		assert.equal(unknown.issues[0].code, 'noteNotInvestment');

		const stockBad = await api.validateNote('stock/alert-bad.md');
		assert.equal(stockBad.kind, 'stock');
		assert.ok(stockBad.issues.some((i) => i.code === 'alertThresholdInvalid'));

		const missing = await api.validateNote('notes/nope.md');
		assert.equal(missing.failed, 1);
		assert.equal(missing.issues[0].code, 'noteNotFound');

		// 双链写法 + 省略 .md
		const viaWiki = await api.validateNote('[[测试基金|别名]]');
		assert.equal(viaWiki.path, FUND_NOTE_PATH);
		assert.equal(viaWiki.failed, 0);

		// path 留空取当前激活笔记
		const active = await api.validateNote();
		assert.equal(active.path, FUND_NOTE_PATH);
	});

	// 4. listInvestmentNotes.
	await check('listInvestmentNotes() 全库清单、过滤与重复代码遮蔽标记', async () => {
		const all = await api.listInvestmentNotes();
		assert.deepEqual(all.map((n) => [n.kind, n.code, n.filePath]), [
			['fund', '020274', FUND_NOTE_PATH],
			['fund', '020274', 'fund/dup/测试基金-副本.md'],
			['fund', '000001', 'fund/bad.md'],
			['stock', '600519', STOCK_NOTE_PATH],
			['stock', '000001', 'stock/alert-bad.md'],
		]);
		const first = all[0];
		assert.equal(first.name, '测试基金');
		assert.equal(first.hasRecordBlock, true);
		assert.equal(first.hasHoldingBlock, true);
		assert.equal(first.shadowed, false);
		assert.equal(all[1].shadowed, true);
		const stock = all.find((n) => n.filePath === STOCK_NOTE_PATH);
		assert.equal(stock.alertBelow, 12.5);
		assert.equal(stock.alertReason, '跌破年线');
		assert.equal(stock.name, '贵州茅台');
		const onlyFund = await api.listInvestmentNotes('fund');
		assert.ok(onlyFund.every((n) => n.kind === 'fund'));
		assert.equal(onlyFund.length, 3);
		const bogus = await api.listInvestmentNotes('bad');
		assert.deepEqual(bogus, []);
		assert.equal((await api.listInvestmentNotes('')).length, all.length, '空字符串应返回全部笔记');
	});

	// 5. getPortfolio.
	await check('getPortfolio() 返回数据中枢快照副本且缺中枢时降级', () => {
		const p = api.getPortfolio();
		assert.equal(p.tradingDay, true);
		assert.equal(p.overview.totalAssets, 1234.5);
		assert.equal(p.cards.length, 1);
		assert.equal(p.pendingRecords.total, 1);
		assert.equal(p.priceAlerts.monitoredCount, 1);
		assert.equal(p.signals[0].code, '020274');
		p.cards[0].holdAmount = 99999;
		assert.equal(api.getPortfolio().cards[0].holdAmount, 1000, '应为副本，不能改写内部快照');
		const noStore = createPublicApi({ app }).getPortfolio();
		assert.equal(noStore.change, 'unavailable');
		assert.ok(noStore.error.length > 0);
	});

	// 6. planRecordImport rules + old plan_trades.py counterfactual.
	const importRows = [
		{ seq: 1, type: '买入', date: '2026-7-8', amount: '200', status: '已确认' },
		{ seq: 2, type: 'buy', date: '2026-11-05', amount: '100', status: '已确认' },
		{ seq: 3, type: 'sell', date: '2026-11-05', amount: '100', shares: '10' },
		{ seq: 4, type: 'buy', date: '2026-11-06', amount: '300', status: '已撤销' },
		{ seq: 5, type: 'buy', date: '2026-11-06', amount: '300', status: '交易进行中' },
		{ seq: 6, type: 'sell', date: '2026-11-07', amount: '500' },
		{ seq: 7, type: 'buy', date: '2099-01-01', amount: '1' },
		{ seq: 8, type: '买入', date: '2026-11-08', amount: '1,000.50', note: '含,逗号' },
		{ seq: 9, type: 'buy', date: '2026-11-08', amount: '1000.50' },
		{ seq: 10, type: 'dividend', date: '2026-11-09', shares: '10' },
		{ seq: 11, type: 'buy', date: '2026-11-10', amount: '2', status: '已成交' },
	];
	let plan;
	await check('planRecordImport() 状态拦截/归一化/去重/冲突/锚点分组', async () => {
		const before = files.get(FUND_NOTE_PATH);
		plan = await api.planRecordImport(FUND_NOTE_PATH, importRows);
		assert.equal(files.get(FUND_NOTE_PATH), before, '规划不得改文件');
		assert.equal(plan.error, undefined);
		assert.equal(plan.blockFound, true);
		assert.equal(plan.existingRecordCount, 2);
		// 1 归一化日期 + 换行写入；5 待确认可录；7 未来日期可录（告警）；8 逗号备注 CSV 引用；11 新增
		assert.deepEqual(plan.toAdd.map((r) => r.seq), [1, 5, 8, 11, 7]);
		const r1 = plan.toAdd.find((r) => r.seq === 1);
		assert.equal(r1.date, '2026-07-08');
		assert.equal(r1.line, 'buy,2026-07-08,200,,,');
		const r8 = plan.toAdd.find((r) => r.seq === 8);
		assert.equal(r8.line, 'buy,2026-11-08,1000.5,,,"含,逗号"');
		assert.equal(r8.amount, '1000.5');
		// 2 既有重复：命中买入 2026-11-05,100
		const s2 = plan.skipped.find((r) => r.seq === 2);
		assert.equal(s2?.reason, 'DUPLICATE_EXISTING');
		assert.equal(s2?.matchedLineNo, 11);
		// 3 同日同金额异类型冲突
		const c3 = plan.conflicts.find((r) => r.seq === 3);
		assert.equal(c3?.code, 'SAME_DAY_SAME_AMOUNT_DIFF_TYPE');
		assert.equal(c3?.existingLines.length, 1);
		// 4 撤销拦截优先于去重
		assert.equal(plan.blocked.find((r) => r.seq === 4)?.code, 'CANCELLED_STATUS');
		// 6 卖出缺份额
		assert.equal(plan.blocked.find((r) => r.seq === 6)?.code, 'SELL_WITHOUT_SHARES');
		// 9 输入内重复
		assert.equal(plan.skipped.find((r) => r.seq === 9)?.reason, 'DUPLICATE_IN_INPUT');
		assert.equal(plan.skipped.find((r) => r.seq === 9)?.matchedSeq, 8);
		// 10 分红缺金额
		assert.equal(plan.blocked.find((r) => r.seq === 10)?.code, 'DIVIDEND_WITHOUT_AMOUNT');
		// 告警
		const w = plan.warnings.join('\n');
		assert.match(w, /PENDING_STATUS:.*交易进行中.*seq=5/);
		assert.match(w, /NORMALIZED_DATE: seq=1 2026-7-8 → 2026-07-08/);
		assert.match(w, /FUTURE_DATE: seq=7 date=2099-01-01/);
		assert.equal(plan.warnings.some((x) => x.includes('seq=4')), false, '撤销行不应再出告警');
		assert.deepEqual(plan.summary, {
			inputRows: 11,
			toAdd: 5,
			skippedDuplicate: 1,
			skippedInputDuplicate: 1,
			blocked: 3,
			conflicts: 1,
		});
		// 锚点：11-08/11-10 晚于最后出售 11-10? 11-10 同日 -> after 11-10；1（07-08）在 11-05 前 -> before 首行
		const g1 = plan.insertionGroups.find((g) => g.position === 'before');
		assert.ok(g1?.newLines.includes('buy,2026-07-08,200,,,'));
		assert.ok(plan.insertionGroups.some((g) => g.newLines.some((l) => l.includes('"含,逗号"'))));
		log(`PLAN: toAdd=${plan.summary.toAdd} skipped=${plan.skipped.length} blocked=${plan.blocked.length} conflicts=${plan.conflicts.length}`);
	});

	await check('反事实：旧 plan_trades.py 拒绝 2026-7-8 且吞掉备注逗号，新 planner 通过', () => {
		const oldScript = path.resolve(root, '../../obsidian-note/.agent/skills/fund-trade-import/scripts/plan_trades.py');
		assert.ok(fs.existsSync(oldScript), `找不到旧 plan_trades.py: ${oldScript}`);
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-cli-verify-'));
		const noteFile = path.join(tmp, 'note.md');
		const rowsFile = path.join(tmp, 'rows.json');
		fs.writeFileSync(
			noteFile,
			['```fund-record', '# note', 'buy,2026-11-05,100,50,,old', '```'].join('\n'),
			'utf8',
		);
		const rows = [
			{ seq: 1, type: '买入', date: '2026-7-8', amount: '200', status: '已确认', note: '' },
			{ seq: 2, type: '买入', date: '2026-11-06', amount: '300', status: '已确认', note: '含,逗号' },
		];
		fs.writeFileSync(rowsFile, JSON.stringify({ rows }), 'utf8');
		const oldOut = JSON.parse(execFileSync('python', [oldScript, '--note', noteFile, '--rows', rowsFile], { encoding: 'utf8' }));
		// 旧实现 FAIL 点
		const oldBlockedDate = oldOut.blocked.some((r) => r.date === '2026-7-8' && String(r.reason).startsWith('BAD_DATE'));
		const oldLine = oldOut.to_add.find((r) => r.date === '2026-11-06')?.line;
		assert.equal(oldBlockedDate, true, '旧脚本应拦截 2026-7-8');
		assert.equal(oldLine, 'buy,2026-11-06,300,,,含 逗号', '旧脚本应把备注逗号替换为空格');
		// 新实现 PASS 点
		const newPlan = planRecordImportContent('note.md', fs.readFileSync(noteFile, 'utf8'), 'fund', rows);
		assert.ok(newPlan.toAdd.some((r) => r.line === 'buy,2026-07-08,200,,,'));
		assert.ok(newPlan.toAdd.some((r) => r.line === 'buy,2026-11-06,300,,,"含,逗号"'));
		fs.rmSync(tmp, { recursive: true, force: true });
		log(`COUNTERFACTUAL: old blocked=${oldOut.blocked.length} oldLine=${oldLine}; new toAdd=${newPlan.toAdd.length}`);
	});

	// 7. applyRecordImport writes only block inner, idempotent, refuses conflicts/unclosed/missing.
	await check('applyRecordImport() 块内写入、保留围栏与块外内容、幂等', async () => {
		const before = files.get(FUND_NOTE_PATH);
		const rows = [
			{ seq: 1, type: '买入', date: '2026-7-8', amount: '200' },
			{ seq: 2, type: 'buy', date: '2026-11-06', amount: '300', status: '交易进行中' },
			{ seq: 3, type: 'buy', date: '2026-11-06', amount: '300', status: '已撤销' },
		];
		const res = await api.applyRecordImport(FUND_NOTE_PATH, rows);
		assert.equal(res.ok, true);
		assert.equal(res.written, 2);
		const after = files.get(FUND_NOTE_PATH);
		assert.notEqual(after, before);
		const expectedAfter = [
			'---',
			'fund_code: "020274"',
			'tags:',
			'  - fund-investment',
			'---',
			'',
			'# 测试基金',
			'',
			fence('fund-record skipTradeNotify', [
				'# 每行一条：type,date,金额[,份额][,手续费][,备注]',
				'',
				'buy,2026-07-08,200,,,',
				'',
				'buy,2026-11-05,100,50,,旧备注',
				'',
				'buy,2026-11-06,300,,,',
				'',
				'sell,2026-11-10,,20,,',
			]),
			'',
			fence('fund-holding', ['# 手动持仓', '编码,名称,比例,当前持仓', '600487,亨通光电,8.2,是', '600522,中天科技']),
			'',
		].join('\n');
		// 逐字等值：块外全文、围栏行属性、块内空行排版与既有行顺序全部受控
		assert.equal(after, expectedAfter);
		// 复用同一批 rows 再写：幂等（toAdd=0，written=0，文件不变）
		const again = await api.applyRecordImport(FUND_NOTE_PATH, rows);
		assert.equal(again.ok, true);
		assert.equal(again.written, 0);
		assert.equal(files.get(FUND_NOTE_PATH), after, '重复写入必须幂等');

		// 冲突拒绝写入，文件不变
		const conflictRows = [{ seq: 1, type: 'sell', date: '2026-07-08', amount: '200', shares: '1' }];
		const conflictRes = await api.applyRecordImport(FUND_NOTE_PATH, conflictRows);
		assert.equal(conflictRes.ok, false);
		assert.equal(conflictRes.written, 0);
		assert.equal(conflictRes.error?.code, 'CONFLICTS_UNRESOLVED');
		assert.equal(files.get(FUND_NOTE_PATH), after);

		// 股票笔记：走 stock-record 块
		const stockBefore = files.get(STOCK_NOTE_PATH);
		const stockRes = await api.applyRecordImport(STOCK_NOTE_PATH, [
			{ seq: 1, type: 'dividend', date: '2026-12-01', amount: '120' },
		]);
		assert.equal(stockRes.ok, true);
		assert.equal(stockRes.written, 1);
		const stockAfter = files.get(STOCK_NOTE_PATH);
		assert.ok(stockAfter.startsWith(stockBefore.slice(0, stockBefore.indexOf('```stock-record'))));
		assert.ok(stockAfter.includes('dividend,2026-12-01,120,,,'));
		// 写回的记录能被插件解析器重新读回，触发不了重复
		const stockAgain = await api.planRecordImport(STOCK_NOTE_PATH, [
			{ seq: 1, type: 'dividend', date: '2026-12-01', amount: '120' },
		]);
		assert.equal(stockAgain.toAdd.length, 0);
		assert.equal(stockAgain.skipped[0].reason, 'DUPLICATE_EXISTING');
	});

	await check('plan/apply 对缺失块、未闭合块、非投资笔记与不存在笔记返回稳定错误码', async () => {
		putNote('fund/no-block.md', { fund_code: '111111', tags: [TAG] }, ['# 无块']);
		const noBlock = await api.planRecordImport('fund/no-block.md', [{ type: 'buy', date: '2026-11-01', amount: '1' }]);
		assert.equal(noBlock.error?.code, 'NO_RECORD_BLOCK');
		assert.equal(noBlock.toAdd.length, 0);

		putNote('fund/unclosed.md', { fund_code: '222222', tags: [TAG] }, ['# 未闭合', '```fund-record', 'buy,2026-11-01,1']);
		const unclosed = await api.planRecordImport('fund/unclosed.md', [{ type: 'buy', date: '2026-11-02', amount: '1' }]);
		assert.equal(unclosed.error?.code, 'BLOCK_NOT_CLOSED');
		const unclosedApply = await api.applyRecordImport('fund/unclosed.md', [{ type: 'buy', date: '2026-11-02', amount: '1' }]);
		assert.equal(unclosedApply.ok, false);
		assert.equal(unclosedApply.error?.code, 'BLOCK_NOT_CLOSED');

		const notInv = await api.planRecordImport('notes/plain.md', []);
		assert.equal(notInv.error?.code, 'NOT_INVESTMENT_NOTE');
		const missing = await api.applyRecordImport('missing/note.md', []);
		assert.equal(missing.ok, false);
		assert.equal(missing.error?.code, 'NOTE_NOT_FOUND');
		assert.equal(missing.written, 0);
	});

	await check('setStockPriceAlert() 设置/清除提醒、阈值校验与错误码', async () => {
		const fmOf = () => frontmatter.get(STOCK_NOTE_PATH) ?? {};
		const set = await api.setStockPriceAlert(STOCK_NOTE_PATH.replace(/\.md$/, ''), 13.25, ' 跌破平台 ');
		assert.equal(set.ok, true);
		assert.equal(set.filePath, STOCK_NOTE_PATH);
		assert.equal(set.code, '600519');
		assert.equal(set.alertBelow, 13.25);
		assert.equal(set.alertReason, '跌破平台');
		assert.equal(fmOf().stock_alert_below, 13.25);
		assert.equal(fmOf().stock_alert_reason, '跌破平台');

		// 空理由：删除 reason 字段但保留阈值
		const noReason = await api.setStockPriceAlert(STOCK_NOTE_PATH, 10, '   ');
		assert.equal(noReason.ok, true);
		assert.equal(noReason.alertReason, '');
		assert.equal(fmOf().stock_alert_below, 10);
		assert.equal('stock_alert_reason' in fmOf(), false);

		// 清除：两个字段都删除
		const cleared = await api.setStockPriceAlert(STOCK_NOTE_PATH, null);
		assert.equal(cleared.ok, true);
		assert.equal(cleared.alertBelow, null);
		assert.equal(cleared.alertReason, '');
		assert.equal('stock_alert_below' in fmOf(), false);
		assert.equal('stock_alert_reason' in fmOf(), false);

		// 非法阈值：拒绝且不改 frontmatter
		frontmatter.set(STOCK_NOTE_PATH, { ...fmOf(), stock_alert_below: 12.5 });
		for (const bad of [0, -1, Number.NaN, 'abc', undefined]) {
			const res = await api.setStockPriceAlert(STOCK_NOTE_PATH, bad, '不应写入');
			assert.equal(res.ok, false, `阈值 ${String(bad)} 应被拒绝`);
			assert.equal(res.error?.code, 'INVALID_THRESHOLD');
			assert.equal(fmOf().stock_alert_below, 12.5);
		}

		// 非股票笔记、笔记不存在
		const fundRes = await api.setStockPriceAlert(FUND_NOTE_PATH, 1);
		assert.equal(fundRes.ok, false);
		assert.equal(fundRes.error?.code, 'NOT_STOCK_NOTE');
		const missingRes = await api.setStockPriceAlert('missing/note.md', 1);
		assert.equal(missingRes.ok, false);
		assert.equal(missingRes.error?.code, 'NOTE_NOT_FOUND');

		// 写失败：processFrontMatter 抛错 -> WRITE_FAILED
		const original = app.fileManager.processFrontMatter;
		app.fileManager.processFrontMatter = async () => {
			throw new Error('disk full');
		};
		try {
			const failedRes = await api.setStockPriceAlert(STOCK_NOTE_PATH, 9.9, 'x');
			assert.equal(failedRes.ok, false);
			assert.equal(failedRes.error?.code, 'WRITE_FAILED');
			assert.match(failedRes.error?.message ?? '', /disk full/);
		} finally {
			app.fileManager.processFrontMatter = original;
		}
	});

	await check('createInvestmentNote() 目录解析、模板正文、重复代码与错误码', async () => {
		const beforeCount = files.size;
		const created = await api.createInvestmentNote('fund', '30123', '新基金:测试');
		assert.equal(created.ok, true);
		assert.equal(created.kind, 'fund');
		assert.equal(created.code, '030123');
		assert.equal(created.name, '新基金 测试');
		assert.equal(created.folder, 'investment/Invest/FundInvest');
		const createdPath = 'investment/Invest/FundInvest/新基金 测试.md';
		assert.equal(created.filePath, createdPath);
		assert.equal(files.size, beforeCount + 1);
		const expectedFundNote = [
			'---',
			'fund_code: "030123"',
			'tags:',
			'  - fund-investment',
			'---',
			'',
			'# 新基金 测试',
			'',
			'```fund-record',
			'# 每行一条：type,date,金额[,份额][,手续费][,备注]',
			'```',
			'',
		].join('\n');
		assert.equal(files.get(createdPath), expectedFundNote, '新建基金笔记正文必须与插件模板逐字一致');

		// 同代码重复建档被拒（stub 的 vault.create 已模拟 metadataCache 登记）
		const dup = await api.createInvestmentNote('fund', '030123', '重复');
		assert.equal(dup.ok, false);
		assert.equal(dup.error?.code, 'DUPLICATE_CODE');
		assert.equal(dup.error?.existingPath, createdPath);

		// 显式 folderPath 覆盖默认目录；名称为空回退 code
		const stock = await api.createInvestmentNote('stock', 'sh600036', '招商银行', 'investment');
		assert.equal(stock.ok, true);
		assert.equal(stock.filePath, 'investment/招商银行.md');
		assert.ok(files.get(stock.filePath).includes('stock_code: "sh600036"'));
		assert.ok(files.get(stock.filePath).includes('  - stock-investment'));
		assert.ok(files.get(stock.filePath).includes('```stock-record'));
		const fallback = await api.createInvestmentNote('stock', '000002');
		assert.equal(fallback.ok, true);
		assert.equal(fallback.filePath, 'investment/Invest/StockInvest/000002.md');

		// 同代码不同 kind 不冲突（fund 与 stock 各自去重）
		const badKind = await api.createInvestmentNote('bond', '123');
		assert.equal(badKind.ok, false);
		assert.equal(badKind.error?.code, 'INVALID_KIND');
		const badFundCode = await api.createInvestmentNote('fund', 'abc');
		assert.equal(badFundCode.error?.code, 'INVALID_CODE');
		const longFund = await api.createInvestmentNote('fund', '1234567');
		assert.equal(longFund.error?.code, 'INVALID_CODE');
		const badStock = await api.createInvestmentNote('stock', 'sh 600036');
		assert.equal(badStock.error?.code, 'INVALID_CODE');
		const missingFolder = await api.createInvestmentNote('fund', '999999', 'X', 'investments/不存在');
		assert.equal(missingFolder.ok, false);
		assert.equal(missingFolder.error?.code, 'FOLDER_NOT_FOUND');
		const escapeFolder = await api.createInvestmentNote('fund', '999999', 'X', '../outside');
		assert.equal(escapeFolder.error?.code, 'INVALID_FOLDER');
		const noDefault = await createPublicApi({ app }).createInvestmentNote('fund', '999999', 'X');
		assert.equal(noDefault.error?.code, 'FOLDER_REQUIRED');
		// 根目录显式 "/" 允许
		const atRoot = await api.createInvestmentNote('fund', '888888', '根目录基金', '/');
		assert.equal(atRoot.ok, true);
		assert.equal(atRoot.filePath, '根目录基金.md');
		assert.equal(atRoot.folder, '/');
	});

	await check('writeHoldingRows() 整块替换格式、校验原子性与非基金拒绝', async () => {
		const holdingPath = 'fund/holding.md';
		const holdingBefore = [
			'---',
			'fund_code: "123456"',
			'tags:',
			'  - fund-investment',
			'---',
			'',
			'# 持仓测试',
			'',
			fence('fund-holding', ['600000,旧行,1,是']),
			'',
			'尾部正文',
		].join('\n');
		putNote(holdingPath, { fund_code: '123456', tags: [TAG] }, [holdingBefore]);
		const res = await api.writeHoldingRows(holdingPath.replace(/\.md$/, ''), [
			{ code: '600487', name: '亨通光电', ratio: '8.2', active: true },
			{ code: 'sh600522', name: '中天科技' },
			{ code: '600030', name: '中信证券', ratio: 5, active: false },
		]);
		assert.equal(res.ok, true);
		assert.equal(res.count, 3);
		assert.deepEqual(res.rows, [
			{ code: '600487', name: '亨通光电', ratio: 8.2, active: true },
			{ code: '600522', name: '中天科技', ratio: null, active: true },
			{ code: '600030', name: '中信证券', ratio: 5, active: false },
		]);
		const expectedHolding = [
			'---',
			'fund_code: "123456"',
			'tags:',
			'  - fund-investment',
			'---',
			'',
			'# 持仓测试',
			'',
			fence('fund-holding', [
				'# 手动补充持仓（CSV，每行：编码,名称,比例,当前持仓；当前持仓填「是」才参与估值图表）',
				'编码,名称,比例,当前持仓',
				'600487,亨通光电,8.2,是',
				'600522,中天科技,,是',
				'600030,中信证券,5,否',
			]),
			'',
			'尾部正文',
		].join('\n');
		assert.equal(files.get(holdingPath), expectedHolding, '替换块时块外内容与写入格式必须精确');

		// 任一行非法：整批拒绝、文件不变、返回 rowErrors
		const bad = await api.writeHoldingRows(holdingPath, [
			{ code: '600487', name: 'A' },
			{ code: '600487', name: 'B' },
			{ code: 'ABC' },
			{ code: '600519', ratio: -1 },
			{ code: '600519', active: 'maybe' },
			{ code: '600519', ratio: 1 },
		]);
		assert.equal(bad.ok, false);
		assert.equal(bad.error?.code, 'INVALID_ROWS');
		assert.deepEqual(bad.rowErrors.map((e) => e.code), [
			'DUPLICATE_CODE',
			'INVALID_CODE',
			'INVALID_RATIO',
			'INVALID_ACTIVE',
		]);
		assert.equal(files.get(holdingPath), expectedHolding, '非法输入不得改动文件');

		// 非基金笔记、找不到笔记
		const notFund = await api.writeHoldingRows(STOCK_NOTE_PATH, [{ code: '600487', name: 'X' }]);
		assert.equal(notFund.error?.code, 'NOT_FUND_NOTE');
		const missing = await api.writeHoldingRows('fund/none.md', []);
		assert.equal(missing.error?.code, 'NOTE_NOT_FOUND');

		// 无 fund-holding 块：在文末追加（不改既有记录块）
		const noHoldingPath = 'fund/no-holding.md';
		const noHoldingBefore = [
			'---',
			'fund_code: "654321"',
			'tags:',
			'  - fund-investment',
			'---',
			'',
			'# 无持仓块',
			'',
			fence('fund-record', ['buy,2026-11-01,100']),
			'',
		].join('\n');
		putNote(noHoldingPath, { fund_code: '654321', tags: [TAG] }, [noHoldingBefore]);
		const appended = await api.writeHoldingRows(noHoldingPath, [{ code: '600000', name: '浦发银行' }]);
		assert.equal(appended.ok, true);
		const afterNoHolding = files.get(noHoldingPath);
		assert.ok(afterNoHolding.startsWith(noHoldingBefore));
		assert.ok(afterNoHolding.includes('```fund-holding'));
		assert.ok(afterNoHolding.includes('600000,浦发银行,,是'));

		// CRLF 笔记写回后仍为 CRLF，块外换行风格不丢
		const crlfHoldingPath = 'fund/holding-crlf.md';
		const crlfHolding = [
			'---',
			'fund_code: "111222"',
			'tags:',
			'  - fund-investment',
			'---',
			'',
			'# 持仓换行',
			'',
			'```fund-holding',
			'600000,旧行,1,是',
			'```',
			'',
		].join('\r\n');
		putNote(crlfHoldingPath, { fund_code: '111222', tags: [TAG] }, [crlfHolding]);
		const crlfRes = await api.writeHoldingRows(crlfHoldingPath, [{ code: '600001', name: '邯郸钢铁' }]);
		assert.equal(crlfRes.ok, true);
		const crlfOut = files.get(crlfHoldingPath);
		assert.ok(crlfOut.includes('600001,邯郸钢铁,,是'));
		assert.equal(crlfOut.replace(/\r\n/g, '').includes('\n'), false, 'CRLF 笔记不应混入 LF');

		// 未闭合的 fund-holding 块必须拒绝写入（不能在文末追加造成结构错配）
		const unclosedHoldingPath = 'fund/holding-unclosed.md';
		const unclosedHolding = [
			'---',
			'fund_code: "222333"',
			'tags:',
			'  - fund-investment',
			'---',
			'',
			'# 未闭合持仓',
			'',
			'```fund-holding',
			'600000,旧行',
		].join('\n');
		putNote(unclosedHoldingPath, { fund_code: '222333', tags: [TAG] }, [unclosedHolding]);
		const unclosedRes = await api.writeHoldingRows(unclosedHoldingPath, [{ code: '600001', name: 'X' }]);
		assert.equal(unclosedRes.ok, false);
		assert.equal(unclosedRes.error?.code, 'BLOCK_NOT_CLOSED');
		assert.equal(files.get(unclosedHoldingPath), unclosedHolding);

		// 必填路径传空字符串不得回退到当前激活笔记
		const emptyPath = await api.writeHoldingRows('', [{ code: '600001', name: 'X' }]);
		assert.equal(emptyPath.ok, false);
		assert.equal(emptyPath.error?.code, 'NOTE_NOT_FOUND');
	});

	await check('validateVaultNotes() 全库汇总、重复代码与问题笔记列表', async () => {
		const vr = await api.validateVaultNotes();
		assert.ok(vr.totalNotes >= 8);
		assert.ok(vr.failed > 0 && vr.failedNotes > 0);
		assert.ok(vr.warned > 0 && vr.warnedNotes > 0);
		assert.deepEqual(
			vr.notes.map((n) => n.path),
			[...vr.notes.map((n) => n.path)].sort(),
		);
		assert.ok(vr.notes.some((n) => n.path === 'fund/bad.md' && n.failed > 0));
		assert.ok(vr.notes.some((n) => n.path === 'stock/alert-bad.md' && n.warned > 0));
		assert.equal(vr.notes.some((n) => n.path === FUND_NOTE_PATH), false, '干净笔记不应出现在问题列表');
		const dup = vr.duplicateCodes.find((d) => d.kind === 'fund' && d.code === '020274');
		assert.deepEqual(dup?.paths, [FUND_NOTE_PATH, 'fund/dup/测试基金-副本.md'].sort());
		assert.equal(vr.duplicateCodes.some((d) => d.code === '030123'), false, '新建唯一代码不应报重复');
		assert.equal(vr.failed, vr.notes.reduce((s, n) => s + n.failed, 0));
		assert.equal(vr.warned, vr.notes.reduce((s, n) => s + n.warned, 0));
	});

	// 8. Pure core functions behave without app (bindability sanity).
	await check('纯函数可独立调用（validateNoteContent / planRecordImportContent）', () => {
		const report = validateNoteContent(
			'x.md',
			fence('stock-record', ['buy,2026-07-02,1800,300,5.02']),
			{ stock_code: '600519', tags: [STOCK_TAG], [ALERT_BELOW_FIELD]: '12.5', [ALERT_REASON_FIELD]: '测试' },
		);
		assert.equal(report.kind, 'stock');
		assert.equal(report.failed, 0);
		assert.equal(report.blocks[0].recordCount, 1);
		const p = planRecordImportContent('x.md', fence('fund-record', []), 'fund', [
			{ type: 'buy', date: '2026-07-01', amount: '100' },
		]);
		assert.equal(p.toAdd.length, 1);
		assert.equal(p.insertionGroups[0].anchorText.startsWith('```'), true);
		assert.ok(p.insertionGroups[0].newLines[0].startsWith('buy,2026-07-01,100'));
		// CRLF 笔记写回后仍为 CRLF（块外逐字保留换行风格）；仅删除符号的伪数字按空值拦截
		const crlf = ['---', '# CRLF 基金', '```fund-record', '```', ''].join('\r\n');
		const plan = planRecordImportContent('crlf.md', crlf, 'fund', [
			{ type: 'buy', date: '2026-07-01', amount: '100' },
		]);
		const out = applyImportPlanToContent(crlf, plan);
		assert.ok(out.includes('\r\n\r\nbuy,2026-07-01,100,,,\r\n'));
		assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, 'CRLF 文档不应混入 LF');
		const badNum = planRecordImportContent('x.md', fence('fund-record', []), 'fund', [
			{ type: 'buy', date: '2026-07-01', amount: '¥' },
		]);
		assert.equal(badNum.blocked[0].code, 'EMPTY_VALUE');
		const zeroAmount = planRecordImportContent('x.md', fence('fund-record', []), 'fund', [
			{ type: 'buy', date: '2026-07-01', amount: '0' },
		]);
		assert.equal(zeroAmount.blocked[0].code, 'EMPTY_VALUE', '金额 0 视为空值，不得写出空记录');
	});
} catch (e) {
	log(`ERROR: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
	finish();
}
