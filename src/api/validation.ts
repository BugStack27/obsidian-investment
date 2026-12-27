import type { App, FrontMatterCache } from 'obsidian';
import { RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG } from '../types';
import { parse as parseCsv } from '../utils/csv';
import { FUND_RECORD_ATTRS, isRecordFence, parseFenceAttrs } from '../utils/blockAttrs';
import {
	ALERT_BELOW_FIELD,
	isFundNote,
	isStockNote,
	readFundNoteInfo,
	readStockNoteInfo,
} from '../utils/frontmatter';
import {
	HOLDING_ACTIVE_VALUES,
	HOLDING_BLOCK_LANG,
	normalizeHoldingCode,
	parseHoldingSource,
} from '../utils/holdingBlock';
import { parseRecordSource } from '../utils/recordParser';
import type { BlockIssue, BlockReport, IssueSeverity, NoteReport } from './types';

const MANAGED_LANGS = [RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG, HOLDING_BLOCK_LANG] as const;

interface RawFence {
	language: string;
	info: string;
	/** 1 基开围栏行 */
	openLine: number;
	closed: boolean;
	innerLines: string[];
}

function scanFences(lines: string[]): RawFence[] {
	const out: RawFence[] = [];
	for (let i = 0; i < lines.length; i++) {
		for (const language of MANAGED_LANGS) {
			const info = isRecordFence(lines[i]!, language);
			if (info == null) continue;
			let close = -1;
			for (let j = i + 1; j < lines.length; j++) {
				if (lines[j]!.trim().startsWith('```')) {
					close = j;
					break;
				}
			}
			if (close < 0) {
				out.push({
					language,
					info,
					openLine: i + 1,
					closed: false,
					innerLines: lines.slice(i + 1),
				});
				i = lines.length;
			} else {
				out.push({
					language,
					info,
					openLine: i + 1,
					closed: true,
					innerLines: lines.slice(i + 1, close),
				});
				i = close;
			}
			break;
		}
	}
	return out;
}

function issue(severity: IssueSeverity, code: string, message: string, line?: number, detail?: string): BlockIssue {
	const out: BlockIssue = { severity, code, message };
	if (line != null) out.line = line;
	if (detail != null) out.detail = detail;
	return out;
}

const LINE_REASON_TEXT: Record<string, string> = {
	columns: '列数不足（至少需要类型与日期）',
	type: '类型不在 buy / sell / dividend 中',
	date: '日期非法（需合法 YYYY-MM-DD）',
	layout: '列错位：日期不在第 2 列',
};

export interface VaultValidationReport {
	/** 识别为基金/股票笔记的篇数 */
	totalNotes: number;
	/** 存在 FAIL 的笔记数 */
	failedNotes: number;
	/** 存在 WARN 的笔记数（含同时有 FAIL 的） */
	warnedNotes: number;
	/** FAIL / WARN 问题总数（按 issue 计数） */
	failed: number;
	warned: number;
	/** 同一代码出现在多篇笔记：仅首篇参与统计，其余被遮蔽 */
	duplicateCodes: { kind: 'fund' | 'stock'; code: string; paths: string[] }[];
	/** 仅包含有 FAIL 或 WARN 的笔记报告（按路径升序） */
	notes: NoteReport[];
}

/** 全库校验所有基金/股票笔记，并汇总重复代码（validateNote 单篇无法发现的跨笔记问题）。 */
export async function validateVaultNotes(app: App): Promise<VaultValidationReport> {
	const reports: NoteReport[] = [];
	const fundPaths = new Map<string, string[]>();
	const stockPaths = new Map<string, string[]>();

	for (const file of app.vault.getMarkdownFiles()) {
		const fm = app.metadataCache.getFileCache(file)?.frontmatter;
		const fund = readFundNoteInfo(fm);
		const stock = readStockNoteInfo(fm);
		const kind: 'fund' | 'stock' | null = isFundNote(fund.code, fund.hasFundTag)
			? 'fund'
			: isStockNote(stock.code, stock.hasStockTag)
				? 'stock'
				: null;
		if (!kind) continue;
		const code = kind === 'fund' ? fund.code! : stock.code!;
		const map = kind === 'fund' ? fundPaths : stockPaths;
		const list = map.get(code);
		if (list) list.push(file.path);
		else map.set(code, [file.path]);
		const content = await app.vault.cachedRead(file);
		reports.push(validateNoteContent(file.path, content, fm));
	}

	const duplicateCodes: VaultValidationReport['duplicateCodes'] = [];
	for (const [kind, map] of [
		['fund', fundPaths],
		['stock', stockPaths],
	] as const) {
		for (const [code, paths] of map) {
			if (paths.length > 1) duplicateCodes.push({ kind, code, paths: [...paths].sort() });
		}
	}
	duplicateCodes.sort((a, b) => a.kind.localeCompare(b.kind) || a.code.localeCompare(b.code));

	const failed = reports.reduce((sum, r) => sum + r.failed, 0);
	const warned = reports.reduce((sum, r) => sum + r.warned, 0);
	const notes = reports
		.filter((r) => r.failed > 0 || r.warned > 0)
		.sort((a, b) => a.path.localeCompare(b.path));
	return {
		totalNotes: reports.length,
		failedNotes: reports.filter((r) => r.failed > 0).length,
		warnedNotes: reports.filter((r) => r.warned > 0).length,
		failed,
		warned,
		duplicateCodes,
		notes,
	};
}

/** 校验单篇笔记内容：识别笔记类型并检查所有受管代码块；纯函数，便于离线验证。 */
export function validateNoteContent(
	path: string,
	content: string,
	frontmatter: FrontMatterCache | null | undefined,
): NoteReport {
	const fund = readFundNoteInfo(frontmatter);
	const stock = readStockNoteInfo(frontmatter);
	const kind: NoteReport['kind'] = isFundNote(fund.code, fund.hasFundTag)
		? 'fund'
		: isStockNote(stock.code, stock.hasStockTag)
			? 'stock'
			: 'unknown';
	const identified = kind !== 'unknown';
	const code = kind === 'fund' ? fund.code : kind === 'stock' ? stock.code : null;
	const noteIssues: BlockIssue[] = [];
	const blocks: BlockReport[] = [];

	if (!identified) {
		noteIssues.push(
			issue(
				'FAIL',
				'noteNotInvestment',
				'笔记缺少 fund_code + fund-investment 或 stock_code + stock-investment，不会被插件识别',
			),
		);
	}
	const fm = frontmatter;
	const rawBelow: unknown = fm?.[ALERT_BELOW_FIELD];
	const rawBelowText =
		typeof rawBelow === 'string' || typeof rawBelow === 'number' ? String(rawBelow).trim() : '';
	if (kind === 'stock' && rawBelowText !== '' && stock.alertBelow == null) {
		noteIssues.push(
			issue('WARN', 'alertThresholdInvalid', `${ALERT_BELOW_FIELD} 必须是有限正数，当前值无效，不会参与监控`),
		);
	}

	const lines = content.replace(/\r\n/g, '\n').split('\n');
	const fences = scanFences(lines);
	const seenRecordLang = new Map<string, number>();

	for (const fence of fences) {
		const issues: BlockIssue[] = [];
		const isRecord = fence.language === RECORD_BLOCK_LANG || fence.language === STOCK_RECORD_BLOCK_LANG;
		const report: BlockReport = {
			language: fence.language,
			info: fence.info,
			line: fence.openLine,
			ok: true,
			issues,
		};

		if (!fence.closed) {
			issues.push(issue('FAIL', 'unclosedBlock', `${fence.language} 代码块缺少结束的 \`\`\``, fence.openLine));
			report.ok = false;
			blocks.push(report);
			continue;
		}

		if (isRecord && kind !== 'unknown' && (kind === 'fund') !== (fence.language === RECORD_BLOCK_LANG)) {
			issues.push(
				issue(
					'WARN',
					'misplacedBlock',
					`${kind === 'fund' ? '基金' : '股票'}笔记里出现了 ${fence.language} 块，插件不会把它当作本笔记的记录`,
					fence.openLine,
				),
			);
		}

		if (fence.language === HOLDING_BLOCK_LANG && kind === 'stock') {
			issues.push(
				issue('WARN', 'misplacedBlock', '股票笔记里的 fund-holding 块不会被读取', fence.openLine),
			);
		}

		if (isRecord) {
			const order = (seenRecordLang.get(fence.language) ?? 0) + 1;
			seenRecordLang.set(fence.language, order);
			if (order > 1) {
				issues.push(
					issue(
						'WARN',
						'multiRecordBlock',
						`同一笔记出现多个 ${fence.language} 块，写回只作用于第一个块`,
						fence.openLine,
					),
				);
			}
			if (fence.language === RECORD_BLOCK_LANG) {
				const attrs = parseFenceAttrs(fence.info, FUND_RECORD_ATTRS);
				if (attrs.unknown.length > 0) {
					issues.push(
						issue(
							'WARN',
							'unknownBlockAttr',
							`无法识别的围栏属性：${attrs.unknown.join('、')}；可用属性：${FUND_RECORD_ATTRS.map((a) => a.name).join('、')}`,
							fence.openLine,
						),
					);
				}
			} else if (fence.info.trim() !== '') {
				issues.push(
					issue(
						'WARN',
						'attrNotSupported',
						`${STOCK_RECORD_BLOCK_LANG} 不支持围栏属性：${fence.info}`,
						fence.openLine,
					),
				);
			}
			const parsed = parseRecordSource(fence.innerLines.join('\n'));
			report.recordCount = parsed.entries.length;
			for (const bad of parsed.unparsed) {
				const line = fence.openLine + 1 + bad.lineIdx;
				issues.push(
					issue(
						'FAIL',
						'recordLine',
						`第 ${line} 行无法解析：${LINE_REASON_TEXT[bad.reason] ?? bad.reason}`,
						line,
						bad.reason,
					),
				);
			}
		} else {
			const rows = parseHoldingSource(fence.innerLines.join('\n'));
			report.holdingRows = rows.length;
			const seenCodes = new Set<string>();
			fence.innerLines.forEach((raw, idx) => {
				const text = raw.trim();
				if (text.length === 0 || text.startsWith('#')) return;
				const line = fence.openLine + 1 + idx;
				const cells = parseCsv(text).map((c) => c.trim());
				const code = normalizeHoldingCode(cells[0] ?? '');
				if (!code) {
					// 首行中文表头是合法写法，不报；其它无法取到 6 位代码的行会被静默跳过
					if (cells[0] === '编码') return;
					issues.push(
						issue(
							'WARN',
							'holdingRowSkipped',
							`第 ${line} 行代码无法取到 6 位数字，插件会跳过该行`,
							line,
						),
					);
					return;
				}
				if (seenCodes.has(code)) {
					issues.push(
						issue('WARN', 'holdingDuplicateCode', `第 ${line} 行代码 ${code} 重复，只保留首行`, line),
					);
					return;
				}
				seenCodes.add(code);
				if (cells.length >= 4) {
					const active = (cells[3] ?? '').trim().toLowerCase();
					const isActive = HOLDING_ACTIVE_VALUES.includes(active);
					if (!isActive) {
						issues.push(
							issue(
								'WARN',
								'holdingInactive',
								`第 ${line} 行第 4 列未写「是」，该行视为非当前持仓（仅存档）`,
								line,
							),
						);
					}
				}
			});
		}

		report.ok = !issues.some((i) => i.severity === 'FAIL');
		blocks.push(report);
	}

	const allIssues = [...noteIssues, ...blocks.flatMap((b) => b.issues)];
	const failed = allIssues.filter((i) => i.severity === 'FAIL').length;
	const warned = allIssues.filter((i) => i.severity === 'WARN').length;
	return {
		path,
		kind,
		identified,
		code,
		total: blocks.length,
		failed,
		warned,
		issues: noteIssues,
		blocks,
	};
}
