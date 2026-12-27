import { TFile, type App } from 'obsidian';
import type { StoreSnapshot } from '../data/investmentStore';
import { RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG } from '../types';
import { findBlockRange } from '../utils/recordMutation';
import { firstHeading } from '../services/fundAnalysis';
import {
	applyPriceAlertFrontmatter,
	isFundNote,
	isStockNote,
	readFundNoteInfo,
	readStockNoteInfo,
} from '../utils/frontmatter';
import { parseAlertBelow } from '../utils/priceAlertCalc';
import { HOLDING_BLOCK_LANG } from '../utils/holdingBlock';
import {
	applyImportPlanToContent,
	failedImportPlan,
	planRecordImportContent,
	type ImportApplyResult,
	type ImportError,
	type ImportPlan,
	type ImportRowInput,
} from '../services/recordImport';
import { buildContract } from './contract';
import { getToolCatalog, PLUGIN_ID } from './tool-catalog';
import type {
	InvestmentContract,
	InvestmentNotesResult,
	InvestmentNoteSummary,
	InvestmentToolDescriptor,
	NoteReport,
	PortfolioReport,
	PortfolioSection,
	PriceAlertUpdateResult,
} from './types';
import { validateNoteContent, validateVaultNotes as runValidateVaultNotes, type VaultValidationReport } from './validation';
import type { InvestmentSettings } from '../settings';
import { createInvestmentNoteInVault, type NoteCreateResult } from '../services/noteCreation';
import {
	readHoldingRowsForNote,
	writeHoldingRowsInVault,
	type HoldingRowInput,
	type HoldingRowsResult,
	type HoldingWriteResult,
} from '../services/holdingWrite';
import {
	DEFAULT_TRADE_QUERY_LIMIT,
	queryTradeRecords,
	type TradeQueryResult,
} from '../services/tradeQuery';

/** Minimal host shape so the API stays testable without a full Obsidian Plugin instance. */
export interface InvestmentApiHost {
	app: App;
	manifest?: { id: string };
	store?: { snapshot: StoreSnapshot };
	settings?: Pick<InvestmentSettings, 'fundFolder' | 'stockFolder'>;
}

/**
 * 供 Obsidian 官方 CLI `obsidian eval` 访问的插件公共接口。
 * 调用形式：`app.plugins.plugins['bs-investment-tracker'].api.<method>(...)`
 * 工具清单：`api.tools()`
 */
export interface InvestmentPublicApi {
	tools(): InvestmentToolDescriptor[];
	describeContract(): InvestmentContract;
	validateNote(path?: string): Promise<NoteReport>;
	listInvestmentNotes(
		kind?: 'fund' | 'stock' | '',
		query?: string,
		limit?: number,
		offset?: number,
	): Promise<InvestmentNotesResult>;
	getPortfolio(sections?: string | string[]): PortfolioReport;
	planRecordImport(notePath: string, rows: ImportRowInput[]): Promise<ImportPlan>;
	applyRecordImport(
		notePath: string,
		rows: ImportRowInput[],
		expectedPlanHash?: string,
		allowConflicts?: boolean,
	): Promise<ImportApplyResult>;
	setStockPriceAlert(
		notePath: string,
		below: number | string | null,
		reason?: string,
	): Promise<PriceAlertUpdateResult>;
	createInvestmentNote(
		kind: 'fund' | 'stock',
		code: string,
		name?: string,
		folderPath?: string,
	): Promise<NoteCreateResult>;
	writeHoldingRows(notePath: string, rows: HoldingRowInput[], clear?: boolean): Promise<HoldingWriteResult>;
	getHoldingRows(notePath: string): Promise<HoldingRowsResult>;
	validateVaultNotes(): Promise<VaultValidationReport>;
	listTradeRecords(
		notePath: string,
		from?: string,
		to?: string,
		limit?: number,
		offset?: number,
	): Promise<TradeQueryResult>;
}

function isFile(app: App, path: string): TFile | null {
	const file = app.vault.getAbstractFileByPath(path);
	return file instanceof TFile ? file : null;
}

/** 接受库内路径、省略 .md、[[双链]]、带 |别名 的写法；留空取当前激活笔记 */
export function resolveVaultFile(app: App, raw?: string): TFile | null {
	let p = (raw ?? '').trim();
	if (p === '') return app.workspace.getActiveFile() ?? null;
	if (p.startsWith('[[') && p.endsWith(']]')) p = p.slice(2, -2);
	const bar = p.indexOf('|');
	if (bar >= 0) p = p.slice(0, bar);
	p = p.replace(/\\/g, '/').replace(/^\.?\//, '');
	if (p === '') return null;
	const candidates = p.endsWith('.md') ? [p] : [`${p}.md`, p];
	for (const candidate of candidates) {
		const file = isFile(app, candidate);
		if (file) return file;
	}
	// 仅文件名/双链简写：按 basename 在全库匹配（Obsidian 同库笔记名唯一）
	const base = p.endsWith('.md') ? p.slice(0, -3) : p;
	if (!base.includes('/')) {
		const byName = app.vault.getMarkdownFiles().find((f) => f.basename === base);
		if (byName) return byName;
	}
	return null;
}

/** 写接口/必填路径接口：不允许空字符串回退到当前激活笔记 */
function resolveExplicitVaultFile(app: App, raw: unknown): TFile | null {
	if (typeof raw !== 'string' || raw.trim() === '') return null;
	return resolveVaultFile(app, raw);
}

function frontmatterOf(app: App, file: TFile) {
	return app.metadataCache.getFileCache(file)?.frontmatter ?? null;
}

function kindOf(app: App, file: TFile): 'fund' | 'stock' | 'unknown' {
	const fm = frontmatterOf(app, file);
	const fund = readFundNoteInfo(fm);
	if (isFundNote(fund.code, fund.hasFundTag)) return 'fund';
	const stock = readStockNoteInfo(fm);
	if (isStockNote(stock.code, stock.hasStockTag)) return 'stock';
	return 'unknown';
}

function notFoundReport(path: string, message: string): NoteReport {
	return {
		path,
		kind: 'unknown',
		identified: false,
		code: null,
		total: 0,
		failed: 1,
		warned: 0,
		issues: [{ severity: 'FAIL', code: 'noteNotFound', message }],
		blocks: [],
	};
}

const ALL_PORTFOLIO_SECTIONS: PortfolioSection[] = [
	'overview',
	'cards',
	'stocks',
	'pendingRecords',
	'failedFunds',
	'priceAlerts',
	'signals',
	'recentTrades',
];

/** getPortfolio 默认只返回轻量分区；明细与近期操作需按需指定 */
export const DEFAULT_PORTFOLIO_SECTIONS: PortfolioSection[] = [
	'overview',
	'pendingRecords',
	'failedFunds',
];

function parsePortfolioSections(raw: unknown): { ok: true; sections: PortfolioSection[] } | { ok: false; invalid: string[] } {
	if (raw == null || raw === '') return { ok: true, sections: [...DEFAULT_PORTFOLIO_SECTIONS] };
	const parts = (Array.isArray(raw) ? raw : [raw])
		.flatMap((item) => (typeof item === 'string' ? item.split(',') : []))
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
	if (parts.length === 0) return { ok: true, sections: [...DEFAULT_PORTFOLIO_SECTIONS] };
	const sections: PortfolioSection[] = [];
	const invalid: string[] = [];
	for (const part of parts) {
		if ((ALL_PORTFOLIO_SECTIONS as string[]).includes(part)) {
			if (!sections.includes(part as PortfolioSection)) sections.push(part as PortfolioSection);
		} else if (!invalid.includes(part)) {
			invalid.push(part);
		}
	}
	return invalid.length > 0 ? { ok: false, invalid } : { ok: true, sections };
}

function cloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

export function createPublicApi(host: InvestmentApiHost): InvestmentPublicApi {
	const { app } = host;
	const pluginId = host.manifest?.id ?? PLUGIN_ID;

	const planForFile = async (notePath: string, rows: ImportRowInput[]): Promise<ImportPlan> => {
		const file = resolveExplicitVaultFile(app, notePath);
		if (!file) {
			return failedImportPlan(notePath, 'unknown', {
				code: 'NOTE_NOT_FOUND',
				message: `找不到笔记：${notePath}`,
			});
		}
		const kind = kindOf(app, file);
		if (kind === 'unknown') {
			return failedImportPlan(file.path, 'unknown', {
				code: 'NOT_INVESTMENT_NOTE',
				message: '笔记缺少基金/股票标识（fund_code + fund-investment 或 stock_code + stock-investment）',
			});
		}
		const content = await app.vault.cachedRead(file);
		return planRecordImportContent(file.path, content, kind, rows);
	};

	return {
		tools: () => getToolCatalog(),
		describeContract: () => buildContract(pluginId, host.settings),
		validateNote: async (path) => {
			const raw = path ?? '';
			const file = resolveVaultFile(app, raw);
			if (!file) {
				return notFoundReport(
					raw,
					raw.trim() === '' ? '未传入 path，且当前没有打开的笔记' : `找不到笔记：${raw}`,
				);
			}
			const content = await app.vault.cachedRead(file);
			return validateNoteContent(file.path, content, frontmatterOf(app, file));
		},
		listInvestmentNotes: async (kind, query, limit, offset) => {
			const fail = (
				code: 'INVALID_KIND' | 'INVALID_LIMIT',
				message: string,
				limitValue = 100,
				offsetValue = 0,
			): InvestmentNotesResult => ({
				ok: false,
				total: 0,
				returned: 0,
				offset: offsetValue,
				limit: limitValue,
				truncated: false,
				notes: [],
				error: { code, message },
			});
			const filterKind = kind != null && kind !== '' ? kind : null;
			if (filterKind != null && filterKind !== 'fund' && filterKind !== 'stock') {
				return fail('INVALID_KIND', "kind 只能是 'fund'、'stock' 或留空");
			}
			const limitValue = limit == null ? 100 : limit;
			if (typeof limitValue !== 'number' || !Number.isInteger(limitValue) || limitValue < 1 || limitValue > 500) {
				return fail('INVALID_LIMIT', 'limit 必须是 1~500 的整数', typeof limitValue === 'number' ? limitValue : 100, 0);
			}
			const offsetValue = offset == null ? 0 : offset;
			if (typeof offsetValue !== 'number' || !Number.isInteger(offsetValue) || offsetValue < 0) {
				return fail('INVALID_LIMIT', 'offset 必须是大于等于 0 的整数', limitValue, 0);
			}
			const funds: InvestmentNoteSummary[] = [];
			const stocks: InvestmentNoteSummary[] = [];
			const seenFund = new Set<string>();
			const seenStock = new Set<string>();
			for (const file of app.vault.getMarkdownFiles()) {
				const fm = frontmatterOf(app, file);
				const fund = readFundNoteInfo(fm);
				const stock = readStockNoteInfo(fm);
				let entryKind: 'fund' | 'stock' | null = null;
				if (isFundNote(fund.code, fund.hasFundTag) && fund.code) entryKind = 'fund';
				else if (isStockNote(stock.code, stock.hasStockTag) && stock.code) entryKind = 'stock';
				if (!entryKind) continue;
				if (filterKind != null && filterKind !== entryKind) continue;
				const code = entryKind === 'fund' ? fund.code! : stock.code!;
				const content = await app.vault.cachedRead(file);
				const lines = content.replace(/\r\n/g, '\n').split('\n');
				const lang = entryKind === 'fund' ? RECORD_BLOCK_LANG : STOCK_RECORD_BLOCK_LANG;
				const hasRecordBlock = findBlockRange(lines, lang) != null;
				const hasHoldingBlock = findBlockRange(lines, HOLDING_BLOCK_LANG) != null;
				let shadowed: boolean;
				if (entryKind === 'fund') {
					shadowed = seenFund.has(code);
					seenFund.add(code);
				} else {
					shadowed = seenStock.has(code);
					seenStock.add(code);
				}
				const entry: InvestmentNoteSummary = {
					kind: entryKind,
					code,
					name: firstHeading(content, code),
					filePath: file.path,
					hasRecordBlock,
					hasHoldingBlock,
					alertBelow: entryKind === 'stock' ? stock.alertBelow : null,
					alertReason: entryKind === 'stock' ? stock.alertReason : '',
					shadowed,
				};
				if (entryKind === 'fund') funds.push(entry);
				else stocks.push(entry);
			}
			funds.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
			stocks.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
			const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
			const filtered = [...funds, ...stocks].filter(
				(entry) =>
					q === '' ||
					entry.code.toLowerCase().includes(q) ||
					entry.name.toLowerCase().includes(q) ||
					entry.filePath.toLowerCase().includes(q),
			);
			const page = filtered.slice(offsetValue, offsetValue + limitValue);
			return {
				ok: true,
				total: filtered.length,
				returned: page.length,
				offset: offsetValue,
				limit: limitValue,
				truncated: offsetValue + page.length < filtered.length,
				notes: page,
			};
		},
		getPortfolio: (rawSections) => {
			const parsed = parsePortfolioSections(rawSections);
			if (!parsed.ok) {
				return {
					change: 'invalid',
					tradingDay: false,
					sections: [],
					ready: false,
					updatedAt: null,
					error: `未知分区：${parsed.invalid.join('、')}；可用：${ALL_PORTFOLIO_SECTIONS.join(',')}`,
				};
			}
			const sections = parsed.sections;
			const snapshot = host.store?.snapshot;
			if (!snapshot) {
				return {
					change: 'unavailable',
					tradingDay: false,
					sections,
					ready: false,
					updatedAt: null,
					error: '数据中枢尚未就绪',
				};
			}
			const data: Partial<PortfolioReport> = {};
			if (sections.includes('overview')) data.overview = cloneJson(snapshot.overview);
			if (sections.includes('cards')) data.cards = cloneJson(snapshot.cards);
			if (sections.includes('stocks')) data.stocks = cloneJson(snapshot.stocks);
			if (sections.includes('pendingRecords')) data.pendingRecords = cloneJson(snapshot.pendingRecords);
			if (sections.includes('failedFunds')) data.failedFunds = cloneJson(snapshot.failedFunds);
			if (sections.includes('priceAlerts')) data.priceAlerts = cloneJson(snapshot.priceAlerts);
			if (sections.includes('signals')) data.signals = cloneJson(snapshot.signals);
			if (sections.includes('recentTrades')) data.recentTrades = cloneJson(snapshot.recentTrades);
			return {
				change: snapshot.change,
				tradingDay: snapshot.tradingDay,
				sections,
				ready: Boolean(snapshot.updatedAt),
				updatedAt: snapshot.updatedAt || null,
				...data,
				...(snapshot.error ? { error: snapshot.error } : {}),
			};
		},
		planRecordImport: (notePath, rows) => planForFile(notePath, rows),
		applyRecordImport: async (notePath, rows, expectedPlanHash, allowConflicts) => {
			const file = resolveExplicitVaultFile(app, notePath);
			if (!file) {
				const plan = failedImportPlan(notePath, 'unknown', {
					code: 'NOTE_NOT_FOUND',
					message: `找不到笔记：${notePath}`,
				});
				return { ok: false, written: 0, error: plan.error, plan };
			}
			const kind = kindOf(app, file);
			if (kind === 'unknown') {
				const plan = failedImportPlan(file.path, 'unknown', {
					code: 'NOT_INVESTMENT_NOTE',
					message: '笔记缺少基金/股票标识（fund_code + fund-investment 或 stock_code + stock-investment）',
				});
				return { ok: false, written: 0, error: plan.error, plan };
			}
			let captured: ImportPlan | null = null;
			let overrideError: ImportError | undefined;
			await app.vault.process(file, (content) => {
				const fresh = planRecordImportContent(file.path, content, kind, rows, {
					allowConflicts: allowConflicts === true,
				});
				captured = fresh;
				if (
					typeof expectedPlanHash === 'string' &&
					expectedPlanHash !== '' &&
					fresh.planHash !== expectedPlanHash
				) {
					overrideError = {
						code: 'PLAN_CHANGED',
						message: '笔记或输入在规划后已变化，请重新调用 planRecordImport 确认',
					};
					return content;
				}
				if (fresh.error || fresh.conflicts.length > 0 || fresh.toAdd.length === 0) return content;
				return applyImportPlanToContent(content, fresh);
			});
			const plan = captured ?? planRecordImportContent(file.path, await app.vault.cachedRead(file), kind, rows);
			if (overrideError) {
				return { ok: false, written: 0, error: overrideError, plan };
			}
			if (plan.error) {
				return { ok: false, written: 0, error: plan.error, plan };
			}
			if (plan.conflicts.length > 0) {
				const error = {
					code: 'CONFLICTS_UNRESOLVED' as const,
					message: `存在 ${plan.conflicts.length} 条同日同金额异类型冲突，需人工确认后再写入`,
				};
				return { ok: false, written: 0, error, plan };
			}
			return { ok: true, written: plan.toAdd.length, plan };
		},
		setStockPriceAlert: async (notePath, below, reason) => {
			const file = resolveExplicitVaultFile(app, notePath);
			if (!file) {
				return {
					ok: false,
					filePath: notePath,
					code: null,
					alertBelow: null,
					alertReason: '',
					error: { code: 'NOTE_NOT_FOUND', message: `找不到笔记：${notePath}` },
				};
			}
			const stock = readStockNoteInfo(frontmatterOf(app, file));
			if (!isStockNote(stock.code, stock.hasStockTag) || !stock.code) {
				return {
					ok: false,
					filePath: file.path,
					code: null,
					alertBelow: null,
					alertReason: '',
					error: {
						code: 'NOT_STOCK_NOTE',
						message: '目标笔记不是股票笔记（需要 stock_code 与非空 stock-investment 标签）',
					},
				};
			}
			const threshold = below === null ? null : parseAlertBelow(below);
			if (below !== null && threshold == null) {
				return {
					ok: false,
					filePath: file.path,
					code: stock.code,
					alertBelow: null,
					alertReason: '',
					error: {
						code: 'INVALID_THRESHOLD',
						message: '提醒阈值必须是有限正数；传 null 表示清除提醒',
					},
				};
			}
			const cleanReason = typeof reason === 'string' ? reason.trim() : '';
			try {
				await app.fileManager.processFrontMatter(file, (frontmatter) => {
					applyPriceAlertFrontmatter(
						frontmatter as Record<string, unknown>,
						threshold,
						cleanReason,
					);
				});
			} catch (e) {
				return {
					ok: false,
					filePath: file.path,
					code: stock.code,
					alertBelow: null,
					alertReason: '',
					error: { code: 'WRITE_FAILED', message: e instanceof Error ? e.message : String(e) },
				};
			}
			return {
				ok: true,
				filePath: file.path,
				code: stock.code,
				alertBelow: threshold,
				alertReason: threshold == null ? '' : cleanReason,
			};
		},
		createInvestmentNote: (kind, code, name, folderPath) =>
			createInvestmentNoteInVault(app, {
				kind,
				code,
				name,
				folderPath,
				defaultFolder:
					kind === 'fund' ? host.settings?.fundFolder : host.settings?.stockFolder,
			}),
		writeHoldingRows: async (notePath, rows, clear) => {
			const file = resolveExplicitVaultFile(app, notePath);
			if (!file) {
				return {
					ok: false,
					filePath: notePath,
					rows: [],
					count: 0,
					error: { code: 'NOTE_NOT_FOUND', message: `找不到笔记：${notePath}` },
				};
			}
			return writeHoldingRowsInVault(app, file.path, rows, { clear: clear === true });
		},
		getHoldingRows: async (notePath) => {
			const file = resolveExplicitVaultFile(app, notePath);
			if (!file) {
				return {
					ok: false,
					notePath,
					code: null,
					name: '',
					blockFound: false,
					rows: [],
					count: 0,
					error: { code: 'NOTE_NOT_FOUND', message: `找不到笔记：${notePath}` },
				};
			}
			return readHoldingRowsForNote(app, file.path);
		},
		validateVaultNotes: () => runValidateVaultNotes(app),
		listTradeRecords: async (notePath, from, to, limit, offset) => {
			const failed = (code: 'NOTE_NOT_FOUND' | 'NOT_INVESTMENT_NOTE', message: string, path: string): TradeQueryResult => ({
				ok: false,
				notePath: path,
				kind: 'unknown',
				code: '',
				name: '',
				from: typeof from === 'string' && from.trim() !== '' ? from.trim() : null,
				to: typeof to === 'string' && to.trim() !== '' ? to.trim() : null,
				total: 0,
				returned: 0,
				offset: offset ?? 0,
				limit: limit ?? DEFAULT_TRADE_QUERY_LIMIT,
				truncated: false,
				records: [],
				error: { code, message },
			});
			const file = resolveExplicitVaultFile(app, notePath);
			if (!file) return failed('NOTE_NOT_FOUND', `找不到笔记：${notePath}`, notePath);
			const kind = kindOf(app, file);
			if (kind === 'unknown') {
				return failed(
					'NOT_INVESTMENT_NOTE',
					'笔记缺少基金/股票标识（fund_code + fund-investment 或 stock_code + stock-investment）',
					file.path,
				);
			}
			const content = await app.vault.cachedRead(file);
			const code =
				kind === 'fund'
					? readFundNoteInfo(frontmatterOf(app, file)).code ?? ''
					: readStockNoteInfo(frontmatterOf(app, file)).code ?? '';
			return queryTradeRecords(file.path, kind, code, firstHeading(content, code), content, {
				from,
				to,
				limit,
				offset,
			});
		},
	};
}
