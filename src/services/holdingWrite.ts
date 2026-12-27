import { TFile, type App } from 'obsidian';
import { isRecordFence } from '../utils/blockAttrs';
import { isFundNote, readFundNoteInfo } from '../utils/frontmatter';
import { findBlockRange } from '../utils/recordMutation';
import {
	HOLDING_ACTIVE_VALUES,
	HOLDING_BLOCK_LANG,
	normalizeHoldingCode,
	parseHoldingSource,
	writeHoldingRows,
	type FundHoldingRow,
} from '../utils/holdingBlock';
import { firstHeading } from './fundAnalysis';

export interface HoldingRowInput {
	code?: unknown;
	name?: unknown;
	ratio?: unknown;
	active?: unknown;
}

export type HoldingWriteErrorCode =
	| 'NOTE_NOT_FOUND'
	| 'NOT_FUND_NOTE'
	| 'BLOCK_NOT_CLOSED'
	| 'EMPTY_ROWS'
	| 'INVALID_ROWS'
	| 'WRITE_FAILED';

export interface HoldingWriteResult {
	ok: boolean;
	filePath: string;
	rows: FundHoldingRow[];
	count: number;
	error?: {
		code: HoldingWriteErrorCode;
		message: string;
	};
	rowErrors?: { index: number; code: string; message: string }[];
}

const INACTIVE_VALUES = ['n', 'no', 'false', '0', '否'];

function scalarText(v: unknown): string {
	return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

function parseRatio(raw: unknown): { ok: true; value: number | null } | { ok: false } {
	if (raw == null) return { ok: true, value: null };
	const text = scalarText(raw).trim();
	if (text === '') return { ok: true, value: null };
	const n = Number(text.replace(/[,，\s]/g, ''));
	if (!Number.isFinite(n) || n < 0) return { ok: false };
	return { ok: true, value: n };
}

function parseActive(raw: unknown): { ok: true; value: boolean } | { ok: false } {
	if (raw == null || raw === '') return { ok: true, value: true };
	if (typeof raw === 'boolean') return { ok: true, value: raw };
	if (raw === 1) return { ok: true, value: true };
	if (raw === 0) return { ok: true, value: false };
	const text = scalarText(raw).trim().toLowerCase();
	if (HOLDING_ACTIVE_VALUES.includes(text)) return { ok: true, value: true };
	if (INACTIVE_VALUES.includes(text)) return { ok: true, value: false };
	return { ok: false };
}

export interface HoldingRowsResult {
	ok: boolean;
	notePath: string;
	code: string | null;
	name: string;
	/** 是否存在闭合的 fund-holding 块；不存在时 rows 为空数组 */
	blockFound: boolean;
	rows: FundHoldingRow[];
	count: number;
	error?: {
		code: 'NOTE_NOT_FOUND' | 'NOT_FUND_NOTE' | 'BLOCK_NOT_CLOSED' | 'READ_FAILED';
		message: string;
	};
}

/** 读取基金笔记当前 fund-holding 块的行；无块返回 blockFound=false，未闭合块报错。 */
export async function readHoldingRowsForNote(
	app: App,
	notePath: string,
): Promise<HoldingRowsResult> {
	const fail = (
		code: 'NOTE_NOT_FOUND' | 'NOT_FUND_NOTE' | 'BLOCK_NOT_CLOSED' | 'READ_FAILED',
		message: string,
		codeValue: string | null = null,
		name = '',
	): HoldingRowsResult => ({
		ok: false,
		notePath,
		code: codeValue,
		name,
		blockFound: false,
		rows: [],
		count: 0,
		error: { code, message },
	});
	const file = app.vault.getAbstractFileByPath(notePath);
	if (!(file instanceof TFile)) return fail('NOTE_NOT_FOUND', `找不到笔记：${notePath}`);
	const info = readFundNoteInfo(app.metadataCache.getFileCache(file)?.frontmatter);
	if (!isFundNote(info.code, info.hasFundTag)) {
		return fail('NOT_FUND_NOTE', '目标笔记不是基金笔记（需要 fund_code + fund-investment 标签）');
	}
	let content: string;
	try {
		content = await app.vault.cachedRead(file);
	} catch (e) {
		return fail('READ_FAILED', e instanceof Error ? e.message : String(e), info.code);
	}
	const name = firstHeading(content, info.code ?? '');
	const lines = content.replace(/\r\n/g, '\n').split('\n');
	const openLine = lines.findIndex((line) => isRecordFence(line, HOLDING_BLOCK_LANG) != null);
	if (openLine < 0) {
		return {
			ok: true,
			notePath,
			code: info.code,
			name,
			blockFound: false,
			rows: [],
			count: 0,
		};
	}
	let closed = false;
	for (let i = openLine + 1; i < lines.length; i++) {
		if (lines[i]!.trim().startsWith('```')) {
			closed = true;
			break;
		}
	}
	if (!closed) {
		return fail('BLOCK_NOT_CLOSED', `${HOLDING_BLOCK_LANG} 代码块缺少结束的 \`\`\``, info.code, name);
	}
	const range = findBlockRange(lines, HOLDING_BLOCK_LANG);
	if (!range) {
		return fail('BLOCK_NOT_CLOSED', `${HOLDING_BLOCK_LANG} 代码块结构无法定位`, info.code, name);
	}
	const rows = parseHoldingSource(lines.slice(range.innerStart, range.innerEnd).join('\n'));
	return {
		ok: true,
		notePath,
		code: info.code,
		name,
		blockFound: true,
		rows,
		count: rows.length,
	};
}

/**
 * 用给定 rows 整体替换基金笔记的 fund-holding 块（无块则在文末追加）。
 * 所有行先完整校验，任一行非法则整批拒绝、不写盘；空数组必须显式传 clear=true 才允许清空。
 * 写入走 `writeHoldingRows` 单入口。
 */
export async function writeHoldingRowsInVault(
	app: App,
	notePath: string,
	rows: unknown,
	options: { clear?: boolean } = {},
): Promise<HoldingWriteResult> {
	const empty = (code: HoldingWriteErrorCode, message: string, filePath = notePath): HoldingWriteResult => ({
		ok: false,
		filePath,
		rows: [],
		count: 0,
		error: { code, message },
	});
	const file = app.vault.getAbstractFileByPath(notePath);
	if (!(file instanceof TFile)) {
		return empty('NOTE_NOT_FOUND', `找不到笔记：${notePath}`);
	}
	const info = readFundNoteInfo(app.metadataCache.getFileCache(file)?.frontmatter);
	if (!isFundNote(info.code, info.hasFundTag)) {
		return empty('NOT_FUND_NOTE', '目标笔记不是基金笔记（需要 fund_code + fund-investment 标签）', file.path);
	}
	if (!Array.isArray(rows)) {
		return empty('INVALID_ROWS', 'rows 必须是数组', file.path);
	}
	// 已有 fund-holding 开围栏却无闭围栏时拒绝写入，避免文末追加后结构错配
	const existing = (await app.vault.cachedRead(file)).replace(/\r\n/g, '\n').split('\n');
	const openLine = existing.findIndex((line) => isRecordFence(line, HOLDING_BLOCK_LANG) != null);
	if (openLine >= 0) {
		let closed = false;
		for (let i = openLine + 1; i < existing.length; i++) {
			if (existing[i]!.trim().startsWith('```')) {
				closed = true;
				break;
			}
		}
		if (!closed) {
			return empty('BLOCK_NOT_CLOSED', `${HOLDING_BLOCK_LANG} 代码块缺少结束的 \`\`\`，拒绝写入`, file.path);
		}
	}

	const out: FundHoldingRow[] = [];
	const rowErrors: { index: number; code: string; message: string }[] = [];
	const seen = new Set<string>();
	rows.forEach((raw, index) => {
		const row = (raw && typeof raw === 'object' ? raw : {}) as HoldingRowInput;
		const code = normalizeHoldingCode(scalarText(row.code).trim());
		if (!code) {
			rowErrors.push({ index, code: 'INVALID_CODE', message: '代码无法取到 6 位数字' });
			return;
		}
		if (seen.has(code)) {
			rowErrors.push({ index, code: 'DUPLICATE_CODE', message: `代码 ${code} 在 rows 中重复` });
			return;
		}
		const ratio = parseRatio(row.ratio);
		if (!ratio.ok) {
			rowErrors.push({ index, code: 'INVALID_RATIO', message: '比例必须是大于等于 0 的数字或留空' });
			return;
		}
		const active = parseActive(row.active);
		if (!active.ok) {
			rowErrors.push({ index, code: 'INVALID_ACTIVE', message: 'active 必须是布尔值，或 是/否 一类取值' });
			return;
		}
		seen.add(code);
		out.push({
			code,
			name: scalarText(row.name).trim(),
			ratio: ratio.value,
			active: active.value,
		});
	});
	if (rowErrors.length > 0) {
		return {
			ok: false,
			filePath: file.path,
			rows: [],
			count: 0,
			error: { code: 'INVALID_ROWS', message: `有 ${rowErrors.length} 行不合法，整批未写入` },
			rowErrors,
		};
	}

	if (out.length === 0 && options.clear !== true) {
		return {
			ok: false,
			filePath: file.path,
			rows: [],
			count: 0,
			error: {
				code: 'EMPTY_ROWS',
				message: 'rows 为空：如需清空 fund-holding 块请显式传 clear=true',
			},
		};
	}
	try {
		await writeHoldingRows(app, file.path, out);
	} catch (e) {
		return empty('WRITE_FAILED', e instanceof Error ? e.message : String(e), file.path);
	}
	return { ok: true, filePath: file.path, rows: out, count: out.length };
}
