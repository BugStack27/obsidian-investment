import { TFolder, type App } from 'obsidian';
import {
	FUND_CODE_FIELD,
	STOCK_CODE_FIELD,
	STOCK_TAG,
	TAG,
	isFundNote,
	isStockNote,
	normalizeFundCode,
	readFundNoteInfo,
	readStockNoteInfo,
} from '../utils/frontmatter';
import {
	FUND_RECORD_BLOCK_TEMPLATE,
	STOCK_RECORD_BLOCK_TEMPLATE,
} from '../utils/recordTemplate';

export type NoteCreateErrorCode =
	| 'INVALID_KIND'
	| 'INVALID_CODE'
	| 'INVALID_FOLDER'
	| 'FOLDER_REQUIRED'
	| 'FOLDER_NOT_FOUND'
	| 'DUPLICATE_CODE'
	| 'WRITE_FAILED';

export interface NoteCreateResult {
	ok: boolean;
	kind: 'fund' | 'stock' | 'unknown';
	code: string;
	name: string;
	/** 实际写入的笔记路径；失败时为空串 */
	filePath: string;
	/** 解析后的库内目录路径（根目录为 "/"）；失败时为空串 */
	folder: string;
	error?: { code: NoteCreateErrorCode; message: string; existingPath?: string };
}

/** 归一化库内目录：\ 转 /、去首尾与重复 / 与 .；含 .. 返回 null（拒绝越界） */
export function normalizeVaultFolder(raw: string): string | null {
	const parts = raw
		.trim()
		.replace(/\\/g, '/')
		.split('/')
		.filter((part) => part.length > 0 && part !== '.');
	if (parts.some((part) => part === '..')) return null;
	return parts.join('/');
}

/** 生成安全的笔记文件名主体（不含 .md）：非法字符转空格、压缩空白、去尾部 .md */
export function safeNoteBase(name: string | undefined, fallbackCode: string): string {
	const cleaned = (name ?? '')
		.trim()
		.replace(/\.md$/i, '')
		.replace(/[\\/:*?"<>|\r\n]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return cleaned || fallbackCode;
}

/** 新建笔记正文：frontmatter 标识 + 一级标题 + 空记录块模板（与右键「添加基金/股票」同源） */
export function buildInvestmentNoteContent(
	kind: 'fund' | 'stock',
	code: string,
	name: string,
): string {
	const heading = name.trim() || code;
	if (kind === 'fund') {
		return [
			'---',
			`${FUND_CODE_FIELD}: "${code}"`,
			'tags:',
			`  - ${TAG}`,
			'---',
			'',
			`# ${heading}`,
			'',
			FUND_RECORD_BLOCK_TEMPLATE,
			'',
		].join('\n');
	}
	return [
		'---',
		`${STOCK_CODE_FIELD}: "${code}"`,
		'tags:',
		`  - ${STOCK_TAG}`,
		'---',
		'',
		`# ${heading}`,
		'',
		STOCK_RECORD_BLOCK_TEMPLATE,
		'',
	].join('\n');
}

/** 校验并归一化新建笔记的代码：基金 1~6 位数字补齐 6 位；股票为无空白的字母数字点组合 */
export function normalizeCreateCode(
	kind: 'fund' | 'stock',
	raw: string,
): { ok: true; code: string } | { ok: false; message: string } {
	const code = raw.trim();
	if (kind === 'fund') {
		if (!/^\d{1,6}$/.test(code)) {
			return { ok: false, message: '基金代码须为 1~6 位数字（自动补齐前导 0 至 6 位）' };
		}
		return { ok: true, code: normalizeFundCode(code) };
	}
	if (code.length === 0 || code.length > 16 || !/^[A-Za-z0-9.]+$/.test(code)) {
		return { ok: false, message: '股票代码须为 1~16 位字母/数字/点（如 600519 或 sh600519）' };
	}
	return { ok: true, code };
}

function existingNotePathByCode(app: App, kind: 'fund' | 'stock', code: string): string | null {
	for (const file of app.vault.getMarkdownFiles()) {
		const fm = app.metadataCache.getFileCache(file)?.frontmatter;
		if (kind === 'fund') {
			const info = readFundNoteInfo(fm);
			if (isFundNote(info.code, info.hasFundTag) && info.code === code) return file.path;
		} else {
			const info = readStockNoteInfo(fm);
			if (isStockNote(info.code, info.hasStockTag) && info.code === code) return file.path;
		}
	}
	return null;
}

export interface CreateInvestmentNoteOptions {
	kind: string;
	code: string;
	name?: string;
	folderPath?: string;
	/** 插件设置里的该类型默认目录；folderPath 优先 */
	defaultFolder?: string;
}

/**
 * 新建基金/股票笔记：校验代码与目录、拒绝重复代码、按插件模板生成正文。
 * 目录优先级：显式 folderPath → 默认目录 → FOLDER_REQUIRED；目录必须已存在，不自动创建。
 */
export async function createInvestmentNoteInVault(
	app: App,
	options: CreateInvestmentNoteOptions,
): Promise<NoteCreateResult> {
	const kind = options.kind;
	if (kind !== 'fund' && kind !== 'stock') {
		return {
			ok: false,
			kind: 'unknown',
			code: '',
			name: '',
			filePath: '',
			folder: '',
			error: { code: 'INVALID_KIND', message: "kind 必须是 'fund' 或 'stock'" },
		};
	}
	const codeInput = typeof options.code === 'string' ? options.code : '';
	const normalized = normalizeCreateCode(kind, codeInput);
	if (!normalized.ok) {
		return {
			ok: false,
			kind,
			code: codeInput,
			name: '',
			filePath: '',
			folder: '',
			error: { code: 'INVALID_CODE', message: normalized.message },
		};
	}
	const code = normalized.code;
	const explicitFolder =
		typeof options.folderPath === 'string' && options.folderPath.trim() !== ''
			? options.folderPath
			: null;
	const fallbackFolder =
		typeof options.defaultFolder === 'string' && options.defaultFolder.trim() !== ''
			? options.defaultFolder
			: null;
	const rawFolder = explicitFolder ?? fallbackFolder;
	if (rawFolder == null) {
		return {
			ok: false,
			kind,
			code,
			name: '',
			filePath: '',
			folder: '',
			error: {
				code: 'FOLDER_REQUIRED',
				message: '未传 folderPath，且插件设置里未配置该类型的默认目录',
			},
		};
	}
	const normalizedFolder = normalizeVaultFolder(rawFolder);
	if (normalizedFolder == null) {
		return {
			ok: false,
			kind,
			code,
			name: '',
			filePath: '',
			folder: '',
			error: { code: 'INVALID_FOLDER', message: `非法目录路径：${rawFolder}（不允许 .. 越界）` },
		};
	}
	const folder = normalizedFolder === '' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(normalizedFolder);
	if (!(folder instanceof TFolder)) {
		return {
			ok: false,
			kind,
			code,
			name: '',
			filePath: '',
			folder: normalizedFolder,
			error: { code: 'FOLDER_NOT_FOUND', message: `目录不存在：${normalizedFolder}（不会自动创建目录）` },
		};
	}

	const duplicate = existingNotePathByCode(app, kind, code);
	if (duplicate) {
		return {
			ok: false,
			kind,
			code,
			name: '',
			filePath: '',
			folder: normalizedFolder,
			error: {
				code: 'DUPLICATE_CODE',
				message: `已存在同代码的${kind === 'fund' ? '基金' : '股票'}笔记：${duplicate}`,
				existingPath: duplicate,
			},
		};
	}

	const name = safeNoteBase(options.name, code);
	const dir = folder.path === '/' || folder.path === '' ? '' : folder.path;
	let fileName = `${name}.md`;
	let i = 2;
	while (app.vault.getAbstractFileByPath(dir ? `${dir}/${fileName}` : fileName)) {
		fileName = `${name} ${i}.md`;
		i++;
	}
	const filePath = dir ? `${dir}/${fileName}` : fileName;
	const content = buildInvestmentNoteContent(kind, code, name);
	try {
		await app.vault.create(filePath, content);
	} catch (e) {
		return {
			ok: false,
			kind,
			code,
			name,
			filePath: '',
			folder: normalizedFolder === '' ? '/' : normalizedFolder,
			error: { code: 'WRITE_FAILED', message: e instanceof Error ? e.message : String(e) },
		};
	}
	return {
		ok: true,
		kind,
		code,
		name,
		filePath,
		folder: normalizedFolder === '' ? '/' : normalizedFolder,
	};
}
