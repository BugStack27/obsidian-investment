import type { Editor } from 'obsidian';
import { RECORD_BLOCK_LANG, STOCK_RECORD_BLOCK_LANG } from '../types';

function recordBlockTemplate(lang: string, hint: string): string {
	return ['```' + lang, hint, '```'].join('\n');
}

/** 基金记录块空模板：新建笔记与插入命令共用，避免两处列说明漂移 */
export const FUND_RECORD_BLOCK_TEMPLATE = recordBlockTemplate(
	RECORD_BLOCK_LANG,
	'# 每行一条：type,date,金额[,份额][,手续费][,备注]',
);

/** 股票记录块空模板：新建笔记与插入命令共用，避免两处列说明漂移 */
export const STOCK_RECORD_BLOCK_TEMPLATE = recordBlockTemplate(
	STOCK_RECORD_BLOCK_LANG,
	'# 每行一条：type,date,金额,数量[,手续费][,备注]',
);

/** 在光标处插入空记录块，前后各留一个空行避免与上下文粘连 */
export function insertRecordBlockAtCursor(editor: Editor, template: string): void {
	const offset = editor.posToOffset(editor.getCursor());
	const source = editor.getValue();
	editor.setValue(`${source.slice(0, offset)}\n${template}\n${source.slice(offset)}`);
}
