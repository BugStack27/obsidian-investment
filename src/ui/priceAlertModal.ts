import { Modal, Notice, Setting, setIcon, TFile } from 'obsidian';
import type InvestmentPlugin from '../main';
import {
	parseAlertBelow,
	type PriceAlertItem,
	type PriceAlertSnapshot,
} from '../utils/priceAlertCalc';
import { fmtMoney, fmtPercent, profitColor } from '../utils/format';
import { openTradeNote } from './tradeList';

/** 设置弹窗的标的：配置来自股票笔记 frontmatter，保存也写回该笔记 */
export interface PriceAlertTarget {
	code: string;
	name: string;
	filePath: string;
	below: number | null;
	reason: string;
}

/**
 * 价格监控清单：列出所有设置了下破阈值的股票（含未持仓自选股），
 * 显示现价 / 提醒价 / 理由与触发状态；点击行打开笔记，铅笔按钮改配置。
 * 打开时主动评估一次行情，并订阅数据中枢在评估完成后重绘。
 */
export class PriceAlertModal extends Modal {
	private readonly plugin: InvestmentPlugin;
	private listEl: HTMLElement | null = null;
	private summaryEl: HTMLElement | null = null;
	private unsub: (() => void) | null = null;

	constructor(plugin: InvestmentPlugin) {
		super(plugin.app);
		this.plugin = plugin;
	}

	onOpen(): void {
		this.modalEl.addClass('inv-price-alert-modal');
		const { contentEl } = this;

		const head = contentEl.createDiv({ cls: 'inv-price-alert-head' });
		head.createSpan({ text: '价格提醒', cls: 'inv-price-alert-title' });
		this.summaryEl = head.createSpan({ cls: 'inv-price-alert-summary' });
		this.listEl = contentEl.createDiv({ cls: 'inv-price-alert-list' });

		this.unsub = this.plugin.store.subscribe((s) => {
			if (s.change === 'full' || s.change === 'alerts') this.render(s.priceAlerts);
		});
		this.render(this.plugin.store.snapshot.priceAlerts);
		void this.plugin.store.refreshPriceAlerts(true);
	}

	onClose(): void {
		if (this.unsub) {
			this.unsub();
			this.unsub = null;
		}
		this.contentEl.empty();
	}

	private render(snapshot: PriceAlertSnapshot): void {
		const list = this.listEl;
		if (!list) return;
		list.empty();

		if (this.summaryEl) {
			this.summaryEl.setText(
				snapshot.monitoredCount === 0
					? '暂无监控'
					: `监控 ${snapshot.monitoredCount} 只 · 已跌破 ${snapshot.triggeredCount} 只` +
							(snapshot.quoteFailedCount > 0
								? ` · ${snapshot.quoteFailedCount} 只行情不可用`
								: ''),
			);
		}

		if (snapshot.items.length === 0) {
			list.createEl('p', {
				text: '还没有监控中的股票。在股票笔记的记录块点击铃铛，或运行命令「设置当前股票价格提醒」，填入低于多少提醒和理由。',
				cls: 'inv-price-alert-empty',
			});
			return;
		}

		for (const item of snapshot.items) {
			this.renderRow(list, item);
		}
	}

	private renderRow(list: HTMLElement, item: PriceAlertItem): void {
		const row = list.createDiv({
			cls: 'inv-price-alert-row' + (item.triggered ? ' is-triggered' : ''),
		});
		row.addEventListener('click', () => {
			openTradeNote(this.plugin.app, this.plugin.settings.openFundInEdit, item.filePath);
		});

		const main = row.createDiv({ cls: 'inv-price-alert-main' });
		const nameRow = main.createDiv({ cls: 'inv-price-alert-name-row' });
		nameRow.createSpan({ text: item.name, cls: 'inv-price-alert-name' });
		nameRow.createSpan({ text: item.code, cls: 'inv-price-alert-code' });
		const state = item.triggered
			? { text: '已跌破', cls: ' is-triggered' }
			: item.price == null
				? { text: '行情不可用', cls: '' }
				: { text: '监控中', cls: '' };
		nameRow.createSpan({ text: state.text, cls: 'inv-price-alert-state' + state.cls });

		const meta = main.createDiv({ cls: 'inv-price-alert-meta' });
		const priceText = item.price != null ? `现价 ${fmtMoney(item.price)}` : '现价 —';
		const priceSpan = meta.createSpan({ text: priceText });
		if (item.changePercent != null) {
			priceSpan.style.color = profitColor(item.changePercent);
			priceSpan.setText(
				`${priceText}（${fmtPercent(item.changePercent / 100, 2, true)}）`,
			);
		}
		meta.createSpan({ text: ` · 提醒价 ${fmtMoney(item.below)}` });

		if (item.reason) {
			main.createDiv({ text: item.reason, cls: 'inv-price-alert-reason' });
		}

		const edit = row.createEl('button', {
			cls: 'inv-btn inv-icon-btn inv-price-alert-edit',
			attr: { type: 'button', 'aria-label': '编辑提醒', title: '编辑提醒' },
		});
		setIcon(edit, 'pencil');
		edit.addEventListener('click', (event) => {
			event.stopPropagation();
			this.openEdit(item);
		});
	}

	private openEdit(item: PriceAlertItem): void {
		new PriceAlertEditModal(this.plugin, {
			code: item.code,
			name: item.name,
			filePath: item.filePath,
			below: item.below,
			reason: item.reason,
		}).open();
	}
}

/**
 * 单只股票的价格提醒设置：阈值必填（大于 0），理由可空；保存走 `processFrontMatter`。
 * 清空阈值保存或点「关闭提醒」会删除 frontmatter 中的两个键，文件变化随后驱动数据中枢刷新。
 */
export class PriceAlertEditModal extends Modal {
	private readonly plugin: InvestmentPlugin;
	private readonly target: PriceAlertTarget;
	private belowInput: string;
	private reasonInput: string;

	constructor(plugin: InvestmentPlugin, target: PriceAlertTarget) {
		super(plugin.app);
		this.plugin = plugin;
		this.target = target;
		this.belowInput = target.below != null ? String(target.below) : '';
		this.reasonInput = target.reason;
	}

	onOpen(): void {
		this.modalEl.addClass('inv-price-alert-edit-modal');
		this.setTitle(`价格提醒 · ${this.target.name}`);
		const { contentEl } = this;

		contentEl.createEl('p', {
			text: `当现价低于设定值时提醒（状态栏铃铛 + 系统通知）。清空阈值或点「关闭提醒」可停止监控。`,
			cls: 'inv-hint',
		});

		new Setting(contentEl)
			.setName('低于该价格提醒')
			.setDesc(`股票代码 ${this.target.code}`)
			.addText((text) => {
				text.inputEl.type = 'number';
				text.inputEl.min = '0';
				text.inputEl.step = '0.01';
				text
					.setPlaceholder('如 12.50')
					.setValue(this.belowInput)
					.onChange((value) => {
						this.belowInput = value;
					});
			});

		new Setting(contentEl)
			.setName('这个价格的理由')
			.setDesc('可空；显示在监控清单与触发通知里。')
			.addText((text) =>
				text
					.setPlaceholder('如 低于近三年低位，估值进入击球区')
					.setValue(this.reasonInput)
					.onChange((value) => {
						this.reasonInput = value;
					}),
			);

		const actions = new Setting(contentEl);
		if (this.target.below != null) {
			actions.addButton((button) =>
				button
					.setButtonText('关闭提醒')
					// minAppVersion 1.7.2 尚不支持 setDestructive；与 ConfirmModal 保持一致
					.setWarning()
					.onClick(() => void this.clear()),
			);
		}
		actions.addButton((button) =>
			button.setButtonText('取消').onClick(() => this.close()),
		);
		actions.addButton((button) =>
			button
				.setButtonText('保存')
				.setCta()
				.onClick(() => void this.save()),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private targetFile(): TFile | null {
		const file = this.plugin.app.vault.getAbstractFileByPath(this.target.filePath);
		return file instanceof TFile ? file : null;
	}

	private async save(): Promise<void> {
		const below = parseAlertBelow(this.belowInput);
		if (below == null) {
			new Notice('请输入大于 0 的提醒价格');
			return;
		}
		const file = this.targetFile();
		if (!file) {
			new Notice('找不到股票笔记，无法保存');
			return;
		}
		const reason = this.reasonInput.trim();
		try {
			await this.plugin.app.fileManager.processFrontMatter(file, (frontmatter) => {
				const fm = frontmatter as Record<string, unknown>;
				fm.stock_alert_below = below;
				if (reason) fm.stock_alert_reason = reason;
				else delete fm.stock_alert_reason;
			});
			new Notice(`已更新 ${this.target.name} 的价格提醒`);
			this.close();
		} catch (e) {
			new Notice(`保存价格提醒失败：${e instanceof Error ? e.message : String(e)}`);
		}
	}

	private async clear(): Promise<void> {
		const file = this.targetFile();
		if (!file) {
			new Notice('找不到股票笔记，无法保存');
			return;
		}
		try {
			await this.plugin.app.fileManager.processFrontMatter(file, (frontmatter) => {
				const fm = frontmatter as Record<string, unknown>;
				delete fm.stock_alert_below;
				delete fm.stock_alert_reason;
			});
			new Notice(`已关闭 ${this.target.name} 的价格提醒`);
			this.close();
		} catch (e) {
			new Notice(`关闭价格提醒失败：${e instanceof Error ? e.message : String(e)}`);
		}
	}
}
