export type InlineEditMode = 'selection' | 'cursor';

export interface CursorContext {
	beforeCursor: string;
	afterCursor: string;
	currentLine: string;
	isInbetweenLines: boolean;
	lineNumber: number;
}

export interface InlineEditContextFile {
	path: string;
	content: string;
}

export interface InlineEditSelectionRequest {
	mode: 'selection';
	instruction: string;
	notePath: string;
	selectedText: string;
	startLine?: number;
	lineCount?: number;
	contextFiles?: InlineEditContextFile[];
}

export interface InlineEditCursorRequest {
	mode: 'cursor';
	instruction: string;
	notePath: string;
	cursorContext: CursorContext;
	contextFiles?: InlineEditContextFile[];
}

export type InlineEditRequest = InlineEditSelectionRequest | InlineEditCursorRequest;

export interface InlineEditResult {
	success: boolean;
	editedText?: string;
	insertedText?: string;
	clarification?: string;
	error?: string;
}

const CONTEXT_LINES_BEFORE = 6;
const CONTEXT_LINES_AFTER = 4;

export function buildCursorContext(
	getLine: (line: number) => string,
	lineCount: number,
	line: number,
	ch: number,
): CursorContext {
	const clampedLine = Math.max(0, Math.min(line, Math.max(0, lineCount - 1)));
	const currentLine = lineCount > 0 ? getLine(clampedLine) : '';
	const beforeLines: string[] = [];
	const startLine = Math.max(0, clampedLine - CONTEXT_LINES_BEFORE);
	for (let i = startLine; i < clampedLine; i++) {
		beforeLines.push(getLine(i));
	}
	const lineBeforeCursor = currentLine.slice(0, Math.max(0, ch));
	if (lineBeforeCursor.length > 0) {
		beforeLines.push(lineBeforeCursor);
	}

	const afterLines: string[] = [];
	const lineAfterCursor = currentLine.slice(Math.max(0, ch));
	if (lineAfterCursor.length > 0) {
		afterLines.push(lineAfterCursor);
	}
	const endLine = Math.min(lineCount - 1, clampedLine + CONTEXT_LINES_AFTER);
	for (let i = clampedLine + 1; i <= endLine; i++) {
		afterLines.push(getLine(i));
	}

	const prevNonEmpty = beforeLines.some((l) => l.trim().length > 0);
	const nextNonEmpty = afterLines.some((l) => l.trim().length > 0);
	const isInbetweenLines = currentLine.trim().length === 0 && prevNonEmpty && nextNonEmpty;

	return {
		beforeCursor: beforeLines.join('\n'),
		afterCursor: afterLines.join('\n'),
		currentLine,
		isInbetweenLines,
		lineNumber: clampedLine + 1,
	};
}

export function normalizeInsertionText(text: string, isInbetweenLines: boolean): string {
	let result = text.replace(/^\r?\n+/, '').replace(/\r?\n+$/, '');
	if (isInbetweenLines && !result.endsWith('\n')) {
		return result;
	}
	return result;
}

export function parseInlineEditResponse(responseText: string): InlineEditResult {
	const trimmed = responseText.trim();
	if (!trimmed) {
		return { success: false, error: 'Empty response' };
	}

	const framed = trimmed.match(/^<(replacement|insertion)>([\s\S]*)<\/\1>$/);
	if (framed) {
		const tag = framed[1];
		const body = framed[2] ?? '';
		return tag === 'replacement'
			? { success: true, editedText: body }
			: { success: true, insertedText: body };
	}

	const replacementMatch = responseText.match(/<replacement>([\s\S]*?)<\/replacement>/);
	if (replacementMatch && replacementMatch[1] !== undefined) {
		return { success: true, editedText: replacementMatch[1] };
	}

	const insertionMatch = responseText.match(/<insertion>([\s\S]*?)<\/insertion>/);
	if (insertionMatch && insertionMatch[1] !== undefined) {
		return { success: true, insertedText: insertionMatch[1] };
	}

	return { success: true, clarification: trimmed };
}

export function buildInlineEditPrompt(request: InlineEditRequest): string {
	const parts: string[] = [];

	if (request.mode === 'selection') {
		const lineInfo =
			request.startLine !== undefined
				? ` (lines ${request.startLine}–${request.startLine + Math.max(0, (request.lineCount ?? 1) - 1)})`
				: '';
		parts.push(
			`Note: ${request.notePath}${lineInfo}`,
			`Instruction: ${request.instruction}`,
			`<selected_text>\n${request.selectedText}\n</selected_text>`,
			'Return the updated replacement wrapped in <replacement>...</replacement>.',
		);
	} else {
		const ctx = request.cursorContext;
		parts.push(
			`Note: ${request.notePath} (line ${ctx.lineNumber})`,
			`Instruction: ${request.instruction}`,
			`<before_cursor>\n${ctx.beforeCursor}\n</before_cursor>`,
			`<after_cursor>\n${ctx.afterCursor}\n</after_cursor>`,
			'Return the text to insert at the cursor wrapped in <insertion>...</insertion>.',
		);
	}

	if (request.contextFiles && request.contextFiles.length > 0) {
		const refs = request.contextFiles
			.map((f) => `<referenced_note path="${f.path}">\n${f.content}\n</referenced_note>`)
			.join('\n\n');
		parts.push(refs);
	}

	return parts.join('\n\n');
}

export function buildInlineEditSystemPrompt(vaultPath?: string): string {
	const vaultLine = vaultPath ? `Vault path: ${vaultPath}\n` : '';
	return `You are Antidian Inline Editor inside Obsidian.
${vaultLine}
Rules:
- Perform ONLY the requested text edit or cursor insertion.
- NEVER call file-writing, delete, move, or shell tools. Read-only vault tools may be used if referenced notes need inspection.
- For selection edits: output ONLY <replacement>...</replacement> containing the exact replacement Markdown (no outer code fences unless part of the note, no commentary).
- For cursor insertions: output ONLY <insertion>...</insertion> containing the text to insert at the cursor (avoid repeating surrounding context).
- Only if the instruction is genuinely ambiguous, reply briefly in plain text asking for clarification (without tags).`;
}
