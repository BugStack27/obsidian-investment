// 价格提醒纯逻辑探针：node scripts/price-alert-check.mjs
import {
	buildPriceAlertSnapshot,
	isTriggered,
	notifiedCodesFor,
	parseAlertBelow,
	pickNewlyTriggered,
	withNotifiedCodes,
} from '../src/utils/priceAlertCalc.ts';

const failures = [];
let checks = 0;

function check(name, actual, expected) {
	checks++;
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		failures.push(
			`${name} → 实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`,
		);
	}
}

// 阈值解析
check('数字原样', parseAlertBelow(12.3), 12.3);
check('数字字符串', parseAlertBelow('12.30'), 12.3);
check('两端空白', parseAlertBelow(' 8 '), 8);
check('零无效', parseAlertBelow(0), null);
check('负数无效', parseAlertBelow(-1), null);
check('非数字无效', parseAlertBelow('abc'), null);
check('空串无效', parseAlertBelow(''), null);
check('null 无效', parseAlertBelow(null), null);
check('undefined 无效', parseAlertBelow(undefined), null);

// 触发判定（等于阈值必须不触发：实现改成 <= 时此条变红）
check('跌破触发', isTriggered(11.99, 12), true);
check('等于不触发', isTriggered(12, 12), false);
check('高于不触发', isTriggered(12.01, 12), false);
check('无行情不触发', isTriggered(null, 12), false);

// 快照统计与排序
const items = [
	{
		code: '600519',
		name: '贵州茅台',
		filePath: 'a.md',
		below: 1500,
		reason: '',
		price: 1400,
		changePercent: -2,
		triggered: true,
	},
	{
		code: '000001',
		name: '平安银行',
		filePath: 'b.md',
		below: 10,
		reason: '',
		price: 8,
		changePercent: -1,
		triggered: true,
	},
	{
		code: '300750',
		name: '宁德时代',
		filePath: 'c.md',
		below: 100,
		reason: '',
		price: 120,
		changePercent: 1,
		triggered: false,
	},
	{
		code: '601318',
		name: '中国平安',
		filePath: 'd.md',
		below: 40,
		reason: '',
		price: null,
		changePercent: null,
		triggered: false,
	},
];
const snapshot = buildPriceAlertSnapshot(items);
check('监控数', snapshot.monitoredCount, 4);
check('触发数', snapshot.triggeredCount, 2);
check('行情不可用数', snapshot.quoteFailedCount, 1);
check(
	'触发项排在前',
	snapshot.items.slice(0, 2).map((item) => item.code).sort(),
	['000001', '600519'],
);
check(
	'未触发项在后',
	snapshot.items.slice(2).map((item) => item.code).sort(),
	['300750', '601318'],
);

// 每日通知去重
const today = '2026-12-14';
check(
	'同日记录生效',
	[...notifiedCodesFor({ recordDate: today, codes: ['600519'] }, today)],
	['600519'],
);
check(
	'跨日记录失效',
	[...notifiedCodesFor({ recordDate: '2026-12-13', codes: ['600519'] }, today)],
	[],
);
check('无记录为空', notifiedCodesFor(undefined, today).size, 0);
check(
	'只挑未通知的触发项',
	pickNewlyTriggered(items, new Set(['600519'])).map((item) => item.code),
	['000001'],
);
check(
	'合并当日已通知',
	withNotifiedCodes({ recordDate: today, codes: ['600519'] }, today, ['000001']),
	{ recordDate: today, codes: ['600519', '000001'] },
);
check(
	'跨日重置后只留本轮',
	withNotifiedCodes({ recordDate: '2026-12-13', codes: ['600519'] }, today, ['000001']),
	{ recordDate: today, codes: ['000001'] },
);

if (failures.length > 0) {
	console.log(`FAIL: ${failures.length} 项断言未通过`);
	for (const failure of failures) console.log(`- ${failure}`);
	process.exit(1);
}

console.log('PASS');
console.log(`已通过 ${checks} 项断言`);
