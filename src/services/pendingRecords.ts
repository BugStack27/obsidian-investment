import type { ResolvedTransaction, TxType } from '../types';

/** 单条待确认记录的摘要（供悬浮名单逐笔点名） */
export interface PendingRecordItem {
	/** 记录日期 YYYY-MM-DD */
	date: string;
	type: TxType;
	/** 短原因：缺当日净值 / 缺金额与份额 */
	reason: string;
}

/** 单只基金的待确认记录聚合 */
export interface PendingRecordFund {
	code: string;
	name: string;
	filePath: string;
	/** 该基金待确认记录笔数 */
	count: number;
	/** 逐笔摘要（按日期升序） */
	items: PendingRecordItem[];
}

/** 全部基金的待确认记录汇总：笔数为 0 时 `funds` 为空数组 */
export interface PendingRecordSummary {
	/** 待确认记录总笔数 */
	total: number;
	/** 按笔数降序、同笔数按名称排序的基金分组 */
	funds: PendingRecordFund[];
}

export const EMPTY_PENDING_RECORDS: PendingRecordSummary = { total: 0, funds: [] };

/** 交易类型的中文短标签（悬浮名单与菜单共用） */
export function txTypeLabel(type: TxType): string {
	if (type === 'buy') return '买入';
	if (type === 'sell') return '卖出';
	return '分红';
}

/**
 * 该记录为什么被排除在持仓与收益之外。
 * `resolvePending` 能在拿到净值时补齐缺项，所以留到 `pending` 只剩两种成因：
 * 金额与份额都没填（净值也救不了），或当日（及其后）没有净值可补。
 */
function pendingReason(tx: ResolvedTransaction): string {
	if (tx.amount === 0 && tx.shares === 0) return '缺金额与份额';
	return '缺当日净值';
}

/** 聚合单只基金的待确认记录；没有待确认记录时返回 null（避免在清单里留空组） */
export function collectPendingRecords(
	resolved: ResolvedTransaction[],
	fund: { code: string; name: string; filePath: string },
): PendingRecordFund | null {
	const items: PendingRecordItem[] = [];
	for (const tx of resolved) {
		if (!tx.pending) continue;
		items.push({ date: tx.date, type: tx.type, reason: pendingReason(tx) });
	}
	if (items.length === 0) return null;
	items.sort((a, b) => a.date.localeCompare(b.date));
	return { code: fund.code, name: fund.name, filePath: fund.filePath, count: items.length, items };
}

/** 汇总各基金的待确认记录：总笔数 + 按笔数降序的基金清单 */
export function summarizePendingRecords(funds: PendingRecordFund[]): PendingRecordSummary {
	const sorted = [...funds].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
	let total = 0;
	for (const f of sorted) total += f.count;
	return { total, funds: sorted };
}
