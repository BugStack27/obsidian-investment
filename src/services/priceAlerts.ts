import type { App } from 'obsidian';
import { firstHeading } from './fundAnalysis';
import { fetchStockQuote } from './stockSdk';
import { isStockNote, readStockNoteInfo } from '../utils/frontmatter';
import { isTriggered, type PriceAlertConfig, type PriceAlertItem } from '../utils/priceAlertCalc';

/**
 * 扫描全库股票笔记，产出价格提醒配置（**只读 frontmatter，纯本地**）。
 * 只收录设置了有效阈值（`stock_alert_below > 0`）的笔记，含未持仓的自选股；
 * 同一代码只取首篇设置了阈值的笔记，与其它股票扫描的 seen 语义一致。
 * 名称优先笔记一级标题，读取失败回退代码；单文件异常吞掉，不中断整体扫描。
 */
export async function collectPriceAlertConfigs(app: App): Promise<PriceAlertConfig[]> {
	const configs: PriceAlertConfig[] = [];
	const seen = new Set<string>();

	for (const file of app.vault.getMarkdownFiles()) {
		const info = readStockNoteInfo(app.metadataCache.getFileCache(file)?.frontmatter);
		if (!isStockNote(info.code, info.hasStockTag) || !info.code) continue;
		if (info.alertBelow == null || seen.has(info.code)) continue;
		seen.add(info.code);

		let name = info.code;
		try {
			name = firstHeading(await app.vault.cachedRead(file), info.code);
		} catch {
			// 读取失败按代码展示，不影响监控可用性
		}
		configs.push({
			code: info.code,
			name,
			filePath: file.path,
			below: info.alertBelow,
			reason: info.alertReason,
		});
	}
	return configs;
}

/** 并行拉取所有监控股的行情（走 stockSdk 60s 缓存），行情不可用时 price 为 null */
export async function evaluatePriceAlerts(app: App): Promise<PriceAlertItem[]> {
	const configs = await collectPriceAlertConfigs(app);
	return Promise.all(
		configs.map(async (config) => {
			const quote = await fetchStockQuote(config.code);
			const price = quote?.price ?? null;
			return {
				...config,
				price,
				changePercent: quote?.changePercent ?? null,
				triggered: isTriggered(price, config.below),
			};
		}),
	);
}
