import { Menu } from 'obsidian';
import { txTypeLabel, type PendingRecordFund, type PendingRecordSummary } from '../services/pendingRecords';

/** 待确认记录行的交互回调 */
export interface PendingRecordHandlers {
	/** 打开该基金笔记，便于补净值 / 补金额 */
	onOpen: (fund: PendingRecordFund) => void;
}

/** 悬浮名单：`名称（代码）— 2 笔：11-10 买入 缺当日净值、…`，多只基金逐行 */
export function pendingRecordLineText(summary: PendingRecordSummary): string {
	return summary.funds
		.map((f) => {
			const items = f.items.map((i) => `${i.date.slice(5)} ${txTypeLabel(i.type)} ${i.reason}`).join('、');
			return `${f.name}（${f.code}）— ${f.count} 笔：${items}`;
		})
		.join('\n');
}

/**
 * 行文案：`2 笔记录待确认（基金名）· 未计入持仓与收益`。
 * 只有一只基金时直接点名，多只时给只数（逐只名单在悬浮与菜单里），避免撑开卡片底行。
 */
export function pendingRecordLineLabel(summary: PendingRecordSummary): string {
	if (summary.total === 0) return '';
	const scope = summary.funds.length === 1 ? summary.funds[0]!.name : `${summary.funds.length} 只基金`;
	return `${summary.total} 笔记录待确认（${scope}）· 未计入持仓与收益`;
}

/** 点击多只基金时弹菜单：逐只基金可打开笔记 */
export function openPendingRecordMenu(
	evt: MouseEvent,
	summary: PendingRecordSummary,
	handlers: PendingRecordHandlers,
): void {
	const menu = new Menu();
	for (const f of summary.funds) {
		menu.addItem((item) =>
			item
				.setTitle(`${f.name}（${f.code}）· ${f.count} 笔待确认`)
				.onClick(() => handlers.onOpen(f)),
		);
	}
	menu.showAtMouseEvent(evt);
}

/**
 * 汇总卡底部的待确认记录行：笔数 + 基金 + 后果，悬浮逐笔原因；
 * 单只基金点击直接打开笔记，多只弹菜单选择。无待确认记录时不渲染。
 */
export function renderPendingRecordLine(
	parent: HTMLElement,
	summary: PendingRecordSummary,
	handlers: PendingRecordHandlers,
): void {
	if (summary.total === 0) return;
	const line = parent.createDiv({
		text: pendingRecordLineLabel(summary),
		cls: 'inv-fund-summary-note is-warning inv-pending-line',
		attr: { title: pendingRecordLineText(summary) },
	});
	line.addEventListener('click', (evt) => {
		const only = summary.funds[0];
		if (summary.funds.length === 1 && only) {
			handlers.onOpen(only);
			return;
		}
		openPendingRecordMenu(evt, summary, handlers);
	});
}
