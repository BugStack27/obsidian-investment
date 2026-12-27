import { RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG, type TxType } from '../types';
import { isRecordFence } from '../utils/blockAttrs';
import { normalizeRecordDate, todayStr } from '../utils/recordDate';
import { parseRecordSource, RECORD_TYPES, serializeTransaction } from '../utils/recordParser';

/** 截图/中文标签到记录类型的唯一映射（planRecordImport 与契约共用） */
export const RECORD_TYPE_ALIASES: Record<string, TxType> = {
	买入: 'buy',
	申购: 'buy',
	定投: 'buy',
	加仓: 'buy',
	认购: 'buy',
	卖出: 'sell',
	赎回: 'sell',
	减仓: 'sell',
	分红: 'dividend',
	红利: 'dividend',
	现金分红: 'dividend',
};

/** 成交状态被拦截的关键词（撤销/失败类，命中即不录） */
export const CANCELLED_STATUS = [
	'撤销',
	'撤单',
	'取消',
	'已退款',
	'退款',
	'退回',
	'失败',
	'未成交',
	'已拒绝',
	'作废',
] as const;

/** 未确认状态关键词（可录但必须告警） */
export const PENDING_STATUS = [
	'进行中',
	'交易中',
	'在途',
	'确认中',
	'待确认',
	'未确认',
	'处理中',
	'待处理',
	'待支付',
	'已受理',
] as const;

export interface ImportRowInput {
	seq?: number;
	type?: unknown;
	date?: unknown;
	amount?: unknown;
	shares?: unknown;
	fee?: unknown;
	note?: unknown;
	status?: unknown;
}

export interface PlannedImportRow {
	seq: number;
	date: string;
	type: TxType;
	amount: string;
	shares: string;
	fee: string;
	note: string;
	line: string;
}

export interface SkippedImportRow {
	seq: number;
	date: string;
	type: string;
	amount: string;
	reason: 'DUPLICATE_EXISTING' | 'DUPLICATE_IN_INPUT';
	matchedLineNo?: number;
	matchedText?: string;
	matchedSeq?: number;
}

export interface BlockedImportRow {
	seq: number;
	date: string;
	type: string;
	status: string;
	amount: string;
	code: string;
	message: string;
}

export interface ConflictImportRow {
	seq: number;
	date: string;
	type: string;
	amount: string;
	code: 'SAME_DAY_SAME_AMOUNT_DIFF_TYPE';
	message: string;
	existingLines: string[];
}

export interface ImportInsertionGroup {
	position: 'after' | 'before';
	/** 锚点行号（1 基，笔记绝对行号） */
	anchorLine: number;
	anchorText: string;
	newLines: string[];
}

export interface ImportError {
	code:
		| 'NO_RECORD_BLOCK'
		| 'BLOCK_NOT_CLOSED'
		| 'NOT_INVESTMENT_NOTE'
		| 'NOTE_NOT_FOUND'
		| 'INVALID_ROWS'
		| 'CONFLICTS_UNRESOLVED'
		| 'PLAN_CHANGED';
	message: string;
}

export interface ImportPlan {
	notePath: string;
	kind: 'fund' | 'stock' | 'unknown';
	/** 规划指纹：由笔记路径/类型/当前全文/输入 rows 计算；applyRecordImport 用它校验确认后是否发生变化 */
	planHash: string;
	blockFound: boolean;
	error?: ImportError;
	fenceOpenLine?: number;
	fenceOpenText?: string;
	fenceCloseLine?: number;
	existingRecordCount: number;
	toAdd: PlannedImportRow[];
	skipped: SkippedImportRow[];
	blocked: BlockedImportRow[];
	conflicts: ConflictImportRow[];
	warnings: string[];
	insertionGroups: ImportInsertionGroup[];
	summary: {
		inputRows: number;
		toAdd: number;
		skippedDuplicate: number;
		skippedInputDuplicate: number;
		blocked: number;
		conflicts: number;
	};
}

export interface ImportApplyResult {
	ok: boolean;
	/** 实际写入的新增行数；拒绝写入或幂等重跑时为 0 */
	written: number;
	error?: ImportError;
	plan: ImportPlan;
}

function emptySummary(inputRows = 0): ImportPlan['summary'] {
	return {
		inputRows,
		toAdd: 0,
		skippedDuplicate: 0,
		skippedInputDuplicate: 0,
		blocked: 0,
		conflicts: 0,
	};
}

/** 53-bit 字符串指纹（cyrb53），用于绑定规划与写入时的笔记状态 */
function hashString(input: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < input.length; i++) {
		const ch = input.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	const out = 4294967296 * (2097151 & h2) + (h1 >>> 0);
	return out.toString(16).padStart(14, '0');
}

function computePlanHash(
	notePath: string,
	kind: ImportPlan['kind'],
	content: string,
	rows: unknown,
): string {
	let rowsText: string;
	try {
		rowsText = JSON.stringify(rows) ?? '';
	} catch {
		rowsText = '[unserializable]';
	}
	return hashString(`${kind}\n${notePath}\n${content.replace(/\r\n/g, '\n')}\n${rowsText}`);
}

function scalarText(v: unknown): string {
	return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

function normalizeNumber(raw: unknown): number | null {
	if (raw == null) return null;
	const s = scalarText(raw).trim();
	if (s === '') return null;
	const cleaned = s.replace(/[,，¥￥\s\u00a0]/g, '');
	if (cleaned === '') return null;
	const n = Number(cleaned);
	return Number.isFinite(n) ? n : null;
}

function fmtNumber(v: number | null): string {
	if (v == null) return '';
	if (v === 0) return '0';
	const s = String(Math.round(v * 1e12) / 1e12);
	return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

function keyOf(date: string, amount: number | null, shares: number | null): string {
	// 金额 0 与空等价（序列化也写成空），统一回落到份额主键，避免写入后幂等失效
	const hasAmount = amount != null && amount !== 0;
	return hasAmount
		? JSON.stringify([date, 'amount', amount])
		: JSON.stringify([date, 'shares', shares ?? 0]);
}

function statusCancelled(status: string): boolean {
	return CANCELLED_STATUS.some((kw) => status.includes(kw));
}

function statusPending(status: string): boolean {
	return PENDING_STATUS.some((kw) => status.includes(kw));
}

function langOf(kind: ImportPlan['kind']): string {
	return kind === 'stock' ? STOCK_RECORD_BLOCK_LANG : RECORD_BLOCK_LANG;
}

/** 路径不存在或类型不识别时返回的统一错误计划 */
export function failedImportPlan(
	notePath: string,
	kind: ImportPlan['kind'],
	error: ImportError,
): ImportPlan {
	return {
		notePath,
		kind,
		planHash: '',
		blockFound: false,
		error,
		existingRecordCount: 0,
		toAdd: [],
		skipped: [],
		blocked: [],
		conflicts: [],
		warnings: [error.message],
		insertionGroups: [],
		summary: emptySummary(0),
	};
}

/** 在整篇笔记中定位第一个指定语言 record 块；未找到闭围栏时 closed=false */
function locateRecordBlock(
	lines: string[],
	lang: string,
): { open: number; close: number | null } | null {
	for (let i = 0; i < lines.length; i++) {
		if (isRecordFence(lines[i]!, lang) == null) continue;
		for (let j = i + 1; j < lines.length; j++) {
			if (lines[j]!.trim().startsWith('```')) return { open: i, close: j };
		}
		return { open: i, close: null };
	}
	return null;
}

/**
 * 只读导入规划：输入笔记原文、笔记类型与截图提取出的 rows，返回可追加行、跳过/拦截/冲突与插入锚点。
 * 纯函数，不依赖 Obsidian；复用插件自身的 CSV、日期归一化、记录解析与行序列化。
 * 顺序固定：状态拦截 → 类型/日期/字段校验 → 与既有记录去重/冲突 → 输入内去重。
 */
export function planRecordImportContent(
	notePath: string,
	content: string,
	kind: ImportPlan['kind'],
	rows: unknown,
	options: { today?: string; allowConflicts?: boolean } = {},
): ImportPlan {
	const planHash = computePlanHash(notePath, kind, content, rows);
	const base: ImportPlan = {
		notePath,
		kind,
		planHash,
		blockFound: false,
		existingRecordCount: 0,
		toAdd: [],
		skipped: [],
		blocked: [],
		conflicts: [],
		warnings: [],
		insertionGroups: [],
		summary: emptySummary(Array.isArray(rows) ? rows.length : 0),
	};
	if (!Array.isArray(rows)) {
		return { ...base, error: { code: 'INVALID_ROWS', message: 'rows 必须是数组' } };
	}
	const today = options.today ?? todayStr();
	const lang = langOf(kind);
	const lines = content.replace(/\r\n/g, '\n').split('\n');
	const located = locateRecordBlock(lines, lang);
	if (!located) {
		return {
			...base,
			warnings: [`NO_RECORD_BLOCK: 该笔记没有 ${lang} 代码块，无法规划写入`],
			error: { code: 'NO_RECORD_BLOCK', message: `笔记中没有 ${lang} 代码块` },
		};
	}
	if (located.close == null) {
		return {
			...base,
			blockFound: true,
			fenceOpenLine: located.open + 1,
			fenceOpenText: lines[located.open]!,
			warnings: [`BLOCK_NOT_CLOSED: ${lang} 代码块缺少结束的 \`\`\`，无法规划写入`],
			error: { code: 'BLOCK_NOT_CLOSED', message: `${lang} 代码块未闭合` },
		};
	}

	const inner = lines.slice(located.open + 1, located.close).join('\n');
	const parsed = parseRecordSource(inner);
	const existing = parsed.entries.map(({ tx, lineIdx }) => {
		const lineNo = located.open + 2 + lineIdx;
		return {
			tx,
			lineNo,
			text: lines[lineNo - 1] ?? '',
			key: keyOf(tx.date, tx.amount, tx.shares),
		};
	});

	const byKey = new Map<string, typeof existing>();
	for (const rec of existing) {
		const list = byKey.get(rec.key);
		if (list) list.push(rec);
		else byKey.set(rec.key, [rec]);
	}

	const seenInInput = new Map<string, number>();
	const planned: PlannedImportRow[] = [];
	const skipped: SkippedImportRow[] = [];
	const blocked: BlockedImportRow[] = [];
	const conflicts: ConflictImportRow[] = [];
	const warnings: string[] = [];

	rows.forEach((raw, idx) => {
		const row = (raw && typeof raw === 'object' ? raw : {}) as ImportRowInput;
		const seq = typeof row.seq === 'number' && Number.isFinite(row.seq) ? row.seq : idx + 1;
		const rawType = scalarText(row.type).trim().toLowerCase();
		const mapped = RECORD_TYPE_ALIASES[rawType] ?? rawType;
		const rawDate = scalarText(row.date).trim();
		const date = normalizeRecordDate(rawDate);
		const amountRaw = normalizeNumber(row.amount);
		const sharesRaw = normalizeNumber(row.shares);
		const amount = amountRaw === 0 ? null : amountRaw;
		const shares = sharesRaw === 0 ? null : sharesRaw;
		const fee = normalizeNumber(row.fee);
		const note = scalarText(row.note).trim().replace(/[\r\n]+/g, ' ');
		const status = scalarText(row.status).trim();
		const displayDate = date ?? rawDate;
		const displayAmount = fmtNumber(amount);

		const blockWith = (code: string, message: string): void => {
			blocked.push({
				seq,
				date: displayDate,
				type: mapped,
				status,
				amount: displayAmount,
				code,
				message,
			});
		};

		// 状态拦截必须先于所有校验与去重：撤销行不占主键、不遮蔽真实成交
		if (status && statusCancelled(status)) {
			blockWith('CANCELLED_STATUS', `状态「${status}」为撤销/失败，非有效成交，禁止入库`);
			return;
		}
		if (!(RECORD_TYPES as readonly string[]).includes(mapped)) {
			blockWith('BAD_TYPE', '交易类型无法映射为 buy/sell/dividend');
			return;
		}
		if (!date) {
			blockWith('BAD_DATE', '日期不是合法 YYYY-MM-DD');
			return;
		}
		if (amount == null && shares == null) {
			blockWith('EMPTY_VALUE', '金额与份额都为空');
			return;
		}
		if (mapped === 'sell' && shares == null) {
			blockWith('SELL_WITHOUT_SHARES', '卖出缺少份额，插件不会减少持仓（仅金额不足以入库）');
			return;
		}
		if (mapped === 'buy' && amount == null) {
			blockWith('BUY_WITHOUT_AMOUNT', '买入缺少金额');
			return;
		}
		if (mapped === 'dividend' && amount == null) {
			blockWith('DIVIDEND_WITHOUT_AMOUNT', '分红缺少金额');
			return;
		}
		if (status && statusPending(status)) {
			warnings.push(
				`PENDING_STATUS: 状态「${status}」尚未确认，已按用户要求录入，需次日核对是否成交 seq=${seq} date=${date}`,
			);
		}
		if (rawDate !== date) {
			warnings.push(`NORMALIZED_DATE: seq=${seq} ${rawDate} → ${date}`);
		}
		if (date > today) {
			warnings.push(`FUTURE_DATE: seq=${seq} date=${date} 晚于今天 ${today}，建议与用户核对`);
		}

		const key = keyOf(date, amount, shares);
		const same = byKey.get(key);
		if (same && same.length > 0) {
			const sameType = same.find((r) => r.tx.type === mapped);
			if (sameType) {
				skipped.push({
					seq,
					date,
					type: mapped,
					amount: displayAmount,
					reason: 'DUPLICATE_EXISTING',
					matchedLineNo: sameType.lineNo,
					matchedText: sameType.text,
				});
				return;
			}
			if (options.allowConflicts !== true) {
				conflicts.push({
					seq,
					date,
					type: mapped,
					amount: displayAmount,
					code: 'SAME_DAY_SAME_AMOUNT_DIFF_TYPE',
					message: '同日同金额已存在不同类型记录，需人工确认',
					existingLines: same.map((r) => r.text),
				});
				return;
			}
			// 用户已确认同日同金额异类型为独立交易：跳过冲突拦截，按普通新增继续
		}
		const seenSeq = seenInInput.get(key);
		if (seenSeq != null) {
			skipped.push({
				seq,
				date,
				type: mapped,
				amount: displayAmount,
				reason: 'DUPLICATE_IN_INPUT',
				matchedSeq: seenSeq,
			});
			return;
		}
		seenInInput.set(key, seq);

		const line = serializeTransaction({
			type: mapped as TxType,
			date,
			amount: amount ?? 0,
			shares: shares ?? 0,
			fee: fee ?? 0,
			note,
		});
		planned.push({
			seq,
			date,
			type: mapped as TxType,
			amount: displayAmount,
			shares: fmtNumber(shares),
			fee: fmtNumber(fee),
			note,
			line,
		});
	});

	planned.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
	const groups = new Map<string, ImportInsertionGroup>();
	const ensureGroup = (
		position: ImportInsertionGroup['position'],
		anchorLine: number,
		anchorText: string,
	): ImportInsertionGroup => {
		const key = `${position}:${anchorLine}`;
		let group = groups.get(key);
		if (!group) {
			group = { position, anchorLine, anchorText, newLines: [] };
			groups.set(key, group);
		}
		return group;
	};
	for (const rec of planned) {
		let anchor: (typeof existing)[number] | null = null;
		for (const ex of existing) {
			if (ex.tx.date <= rec.date) anchor = ex;
			else break;
		}
		if (anchor) {
			ensureGroup('after', anchor.lineNo, anchor.text).newLines.push(rec.line);
			continue;
		}
		if (existing.length > 0) {
			const first = existing[0]!;
			ensureGroup('before', first.lineNo, first.text).newLines.push(rec.line);
			continue;
		}
		// 块内没有既有记录：锚到块内最后一行非空内容（通常是注释行），而不是围栏行
		let anchorIdx = located.open;
		for (let k = located.close - 1; k > located.open; k--) {
			if (lines[k]!.trim()) {
				anchorIdx = k;
				break;
			}
		}
		ensureGroup('after', anchorIdx + 1, lines[anchorIdx] ?? '').newLines.push(rec.line);
	}

	const insertionGroups = [...groups.values()].sort(
		(a, b) => a.anchorLine - b.anchorLine || a.position.localeCompare(b.position),
	);
	return {
		...base,
		blockFound: true,
		fenceOpenLine: located.open + 1,
		fenceOpenText: lines[located.open]!,
		fenceCloseLine: located.close + 1,
		existingRecordCount: existing.length,
		toAdd: planned,
		skipped,
		blocked,
		conflicts,
		warnings,
		insertionGroups,
		summary: {
			inputRows: rows.length,
			toAdd: planned.length,
			skippedDuplicate: skipped.filter((s) => s.reason === 'DUPLICATE_EXISTING').length,
			skippedInputDuplicate: skipped.filter((s) => s.reason === 'DUPLICATE_IN_INPUT').length,
			blocked: blocked.length,
			conflicts: conflicts.length,
		},
	};
}

/**
 * 把规划结果应用到笔记原文：只做行插入，不修改既有行、围栏行与块外内容。
 * 新增记录之间按空行分隔，并保持与相邻非空行/围栏的间隔。
 */
export function applyImportPlanToContent(content: string, plan: ImportPlan): string {
	if (plan.error || plan.insertionGroups.length === 0) return content;
	// 保留原笔记换行风格：CRLF 笔记写回后块外仍是 CRLF
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.replace(/\r\n/g, '\n').split('\n');
	const sorted = [...plan.insertionGroups].sort((a, b) => b.anchorLine - a.anchorLine);
	for (const group of sorted) {
		const index = group.position === 'after' ? group.anchorLine : group.anchorLine - 1;
		const prev = index > 0 ? lines[index - 1] : undefined;
		const next = index < lines.length ? lines[index] : undefined;
		const block: string[] = [];
		if (prev != null && prev.trim() !== '') block.push('');
		group.newLines.forEach((line, i) => {
			if (i > 0) block.push('');
			block.push(line);
		});
		// 下一个非空且不是闭围栏时补空行，避免与后续记录粘连
		if (next != null && next.trim() !== '' && !next.trim().startsWith('```')) block.push('');
		lines.splice(index, 0, ...block);
	}
	return lines.join(eol);
}
