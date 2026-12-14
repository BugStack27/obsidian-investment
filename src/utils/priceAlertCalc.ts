/** 股票价格下破提醒的纯逻辑：阈值解析、触发判定、快照统计与每日通知去重（不依赖 Obsidian）。 */

/** 一条监控配置（来自股票笔记 frontmatter） */
export interface PriceAlertConfig {
	code: string;
	name: string;
	filePath: string;
	/** 提醒阈值：现价严格低于该值才触发 */
	below: number;
	/** 设定该价格的理由（可空） */
	reason: string;
}

/** 评估后的监控条目（补上行情与触发状态） */
export interface PriceAlertItem extends PriceAlertConfig {
	/** 最新价；行情不可用为 null */
	price: number | null;
	changePercent: number | null;
	triggered: boolean;
}

export interface PriceAlertSnapshot {
	/** 已按「触发在前 → 名称」排序 */
	items: PriceAlertItem[];
	monitoredCount: number;
	triggeredCount: number;
	/** 有配置但拉不到行情的数量（不参与触发判定） */
	quoteFailedCount: number;
}

/** 当日已通知记录：recordDate 不一致时整份失效，与买卖信号状态同语义 */
export interface PriceAlertNotifyRecord {
	recordDate: string;
	codes: string[];
}

export const EMPTY_PRICE_ALERTS: PriceAlertSnapshot = {
	items: [],
	monitoredCount: 0,
	triggeredCount: 0,
	quoteFailedCount: 0,
};

/** 解析 frontmatter / 输入框里的阈值：仅接受有限且大于 0 的数字；非法返回 null */
export function parseAlertBelow(raw: unknown): number | null {
	const n =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && raw.trim() !== ''
				? Number(raw.trim())
				: Number.NaN;
	return Number.isFinite(n) && n > 0 ? n : null;
}

/** 触发判定：严格小于阈值；无行情（null）不触发 */
export function isTriggered(price: number | null, below: number): boolean {
	return price != null && Number.isFinite(price) && price < below;
}

/** 由评估条目生成快照：触发项在前，组内按名称（中文）升序，并统计数量 */
export function buildPriceAlertSnapshot(items: PriceAlertItem[]): PriceAlertSnapshot {
	const sorted = [...items].sort((a, b) => {
		if (a.triggered !== b.triggered) return a.triggered ? -1 : 1;
		return a.name.localeCompare(b.name, 'zh');
	});
	let triggeredCount = 0;
	let quoteFailedCount = 0;
	for (const item of sorted) {
		if (item.triggered) triggeredCount++;
		else if (item.price == null) quoteFailedCount++;
	}
	return { items: sorted, monitoredCount: sorted.length, triggeredCount, quoteFailedCount };
}

/** 取当日已通知的代码集合；日期不一致或没有记录时为空集 */
export function notifiedCodesFor(
	record: PriceAlertNotifyRecord | undefined,
	today: string,
): Set<string> {
	if (!record || record.recordDate !== today) return new Set();
	return new Set(record.codes);
}

/** 本轮首次跌破且当天尚未通知的条目 */
export function pickNewlyTriggered(
	items: PriceAlertItem[],
	notified: ReadonlySet<string>,
): PriceAlertItem[] {
	return items.filter((item) => item.triggered && !notified.has(item.code));
}

/** 把本轮通知过的代码并入当日记录（跨日自动重置） */
export function withNotifiedCodes(
	record: PriceAlertNotifyRecord | undefined,
	today: string,
	codes: string[],
): PriceAlertNotifyRecord {
	const next = notifiedCodesFor(record, today);
	for (const code of codes) next.add(code);
	return { recordDate: today, codes: [...next] };
}
