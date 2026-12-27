import { RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG, type TxType } from '../types';
import { listRecordBlocks, parseRecordSource } from '../utils/recordParser';
import { normalizeRecordDate } from '../utils/recordDate';

export interface TradeRecordItem {
	/** 该行在笔记中的绝对行号（1 基） */
	line: number;
	type: TxType;
	date: string;
	/** 记录里写的金额；留空或 0 时为 null（基金买入等由插件按净值推导） */
	amount: number | null;
	/** 记录里写的份额；留空或 0 时为 null */
	shares: number | null;
	/** 记录里写的手续费；留空或 0 时为 null */
	fee: number | null;
	note: string;
}

export interface TradeQueryError {
	code:
		| 'NOTE_NOT_FOUND'
		| 'NOT_INVESTMENT_NOTE'
		| 'NO_RECORD_BLOCK'
		| 'INVALID_DATE'
		| 'INVALID_RANGE'
		| 'INVALID_LIMIT';
	message: string;
}

export interface TradeQueryResult {
	ok: boolean;
	notePath: string;
	kind: 'fund' | 'stock' | 'unknown';
	code: string;
	name: string;
	/** 生效的起始日期（含）；未指定为 null */
	from: string | null;
	/** 生效的结束日期（含）；未指定为 null */
	to: string | null;
	/** 时间范围内的记录总数（分页前） */
	total: number;
	/** 本页返回条数 */
	returned: number;
	offset: number;
	limit: number;
	/** 是否还有未返回的记录（offset + returned < total） */
	truncated: boolean;
	records: TradeRecordItem[];
	error?: TradeQueryError;
}

export const DEFAULT_TRADE_QUERY_LIMIT = 200;
export const MAX_TRADE_QUERY_LIMIT = 500;

function parseBound(raw: unknown): { ok: true; value: string | null } | { ok: false } {
	if (raw == null) return { ok: true, value: null };
	const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
	if (text === '') return { ok: true, value: null };
	const date = normalizeRecordDate(text);
	if (!date) return { ok: false };
	return { ok: true, value: date };
}

function parseInteger(raw: unknown, fallback: number): number | null {
	if (raw == null || raw === '') return fallback;
	const n =
		typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
	return Number.isInteger(n) ? n : null;
}

/**
 * 查询单篇基金/股票笔记某个日期范围内的交易记录（纯函数，不联网、不改文件）。
 * 日期范围闭区间；结果按日期升序、同日按笔记行号升序；支持 limit/offset 分页控制返回体积。
 */
export function queryTradeRecords(
	notePath: string,
	kind: 'fund' | 'stock',
	code: string,
	name: string,
	content: string,
	options: { from?: unknown; to?: unknown; limit?: unknown; offset?: unknown } = {},
): TradeQueryResult {
	const base = {
		notePath,
		kind,
		code,
		name,
		offset: 0,
		limit: DEFAULT_TRADE_QUERY_LIMIT,
		total: 0,
		returned: 0,
		truncated: false,
		records: [] as TradeRecordItem[],
	};
	const fromParsed = parseBound(options.from);
	if (!fromParsed.ok) {
		return {
			...base,
			ok: false,
			from: null,
			to: null,
			error: { code: 'INVALID_DATE', message: 'from 必须是合法日期（YYYY-MM-DD）或留空' },
		};
	}
	const toParsed = parseBound(options.to);
	if (!toParsed.ok) {
		return {
			...base,
			ok: false,
			from: fromParsed.value,
			to: null,
			error: { code: 'INVALID_DATE', message: 'to 必须是合法日期（YYYY-MM-DD）或留空' },
		};
	}
	const from = fromParsed.value;
	const to = toParsed.value;
	if (from && to && from > to) {
		return {
			...base,
			ok: false,
			from,
			to,
			error: { code: 'INVALID_RANGE', message: `起始日期 ${from} 晚于结束日期 ${to}` },
		};
	}
	const limit = parseInteger(options.limit, DEFAULT_TRADE_QUERY_LIMIT);
	if (limit == null || limit < 1 || limit > MAX_TRADE_QUERY_LIMIT) {
		return {
			...base,
			ok: false,
			from,
			to,
			error: {
				code: 'INVALID_LIMIT',
				message: `limit 必须是 1~${MAX_TRADE_QUERY_LIMIT} 的整数`,
			},
		};
	}
	const offset = parseInteger(options.offset, 0);
	if (offset == null || offset < 0) {
		return {
			...base,
			ok: false,
			from,
			to,
			limit,
			error: { code: 'INVALID_LIMIT', message: 'offset 必须是大于等于 0 的整数' },
		};
	}

	const lang = kind === 'stock' ? STOCK_RECORD_BLOCK_LANG : RECORD_BLOCK_LANG;
	const normalized = content.replace(/\r\n/g, '\n');
	const block = listRecordBlocks(normalized, lang)[0];
	if (!block) {
		return {
			...base,
			ok: false,
			from,
			to,
			limit,
			offset,
			error: { code: 'NO_RECORD_BLOCK', message: `笔记中没有 ${lang} 代码块` },
		};
	}
	const parsed = parseRecordSource(block.inner);
	const matched: TradeRecordItem[] = [];
	for (const { tx, lineIdx } of parsed.entries) {
		if (from && tx.date < from) continue;
		if (to && tx.date > to) continue;
		matched.push({
			line: block.fenceLine + lineIdx + 2,
			type: tx.type,
			date: tx.date,
			amount: tx.amount === 0 ? null : tx.amount,
			shares: tx.shares === 0 ? null : tx.shares,
			fee: tx.fee === 0 ? null : tx.fee,
			note: tx.note,
		});
	}
	matched.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.line - b.line));
	const page = matched.slice(offset, offset + limit);
	return {
		ok: true,
		notePath,
		kind,
		code,
		name,
		from,
		to,
		total: matched.length,
		returned: page.length,
		offset,
		limit,
		truncated: offset + page.length < matched.length,
		records: page,
	};
}
