import type { PortfolioOverview } from '../services/portfolioOverview';
import { todayProfitDateLabel } from '../services/portfolioOverview';
import { fmtMoney, fmtPercent, fmtSignedMoney, profitColor } from '../utils/format';

/** 状态栏「今日盈亏」悬浮明细窗：状态条上只留今日收益，其余汇总指标移到这里展示 */
export interface SummaryHoverCard {
	/** 在锚点元素上方（空间不足时下方）显示明细 */
	show(anchor: HTMLElement, ov: PortfolioOverview): void;
	/** 显示期间数据刷新（盘中估值）时原地重绘 */
	update(ov: PortfolioOverview): void;
	hide(): void;
	destroy(): void;
}

function renderRows(root: HTMLElement, ov: PortfolioOverview): void {
	root.empty();
	const row = (label: string, value: string, color?: string) => {
		const r = root.createDiv({ cls: 'inv-sb-pop-row' });
		r.createSpan({ text: label, cls: 'inv-sb-pop-label' });
		const v = r.createSpan({ text: value, cls: 'inv-sb-pop-value' });
		if (color) v.style.color = color;
	};
	row('总资产', fmtMoney(ov.totalAssets));
	row('累计收益', fmtSignedMoney(ov.totalProfit), profitColor(ov.totalProfit));
	if (ov.fundCount > 0) {
		row('年化', fmtPercent(ov.annualized, 2, true), profitColor(ov.annualized));
		row(
			`${todayProfitDateLabel(ov.todayProfitDate)}盈亏`,
			fmtSignedMoney(ov.todayProfit),
			profitColor(ov.todayProfit),
		);
	} else {
		row('年化', '—');
	}
	if (ov.stockCount > 0 || ov.unpricedStockCount > 0) {
		root.createDiv({ cls: 'inv-sb-pop-note', text: '年化与今日盈亏仅统计基金' });
	}
	if (ov.unpricedStockCount > 0) {
		root.createDiv({
			cls: 'inv-sb-pop-note is-warning',
			text: `${ov.unpricedStockCount} 只股票无行情，未计入`,
		});
	}
}

export function createSummaryHoverCard(): SummaryHoverCard {
	const root = document.body.createDiv({ cls: 'inv-sb-pop' });
	let visible = false;
	let anchorEl: HTMLElement | null = null;

	const position = () => {
		if (!anchorEl) return;
		const rect = anchorEl.getBoundingClientRect();
		const w = root.offsetWidth;
		const h = root.offsetHeight;
		const margin = 8;
		const left = Math.max(
			margin,
			Math.min(rect.left + rect.width / 2 - w / 2, window.innerWidth - w - margin),
		);
		// 状态栏贴底，优先显示在锚点上方；上方放不下时翻转到下方
		let top = rect.top - h - margin;
		if (top < margin) top = Math.min(window.innerHeight - h - margin, rect.bottom + margin);
		root.style.left = `${Math.round(left)}px`;
		root.style.top = `${Math.round(top)}px`;
	};

	const hide = () => {
		if (!visible) return;
		visible = false;
		anchorEl = null;
		root.removeClass('is-visible');
	};

	return {
		show(anchor, ov) {
			anchorEl = anchor;
			renderRows(root, ov);
			root.addClass('is-visible');
			visible = true;
			position();
		},
		update(ov) {
			if (!visible) return;
			renderRows(root, ov);
			position();
		},
		hide,
		destroy() {
			hide();
			root.remove();
		},
	};
}
