import type { ValidationError, ValidationWarning } from '../types/changes';

export interface ContentGuardResult {
	errors: Array<Omit<ValidationError, 'operationIndex'>>;
	warnings: Array<Omit<ValidationWarning, 'operationIndex'>>;
}

function fileExtension(path: string): string {
	const name = path.split('/').pop() ?? '';
	const dot = name.lastIndexOf('.');
	return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts the raw frontmatter block (from opening `---` through closing `---`/`...`,
 * or to EOF if unclosed) when a Markdown file starts with `---` on line 1.
 */
function extractFrontmatterSpan(content: string): {
	raw: string;
	bodyLines: string[];
	closed: boolean;
} | null {
	const normalized = content.replace(/^\uFEFF/, '');
	const lines = normalized.split(/\r?\n/);
	if ((lines[0] ?? '').trim() !== '---') return null;

	for (let i = 1; i < lines.length; i++) {
		const trimmed = (lines[i] ?? '').trim();
		if (trimmed === '---' || trimmed === '...') {
			return {
				raw: lines.slice(0, i + 1).join('\n'),
				bodyLines: lines.slice(1, i),
				closed: true,
			};
		}
	}

	return {
		raw: normalized,
		bodyLines: lines.slice(1),
		closed: false,
	};
}

function validateYamlFrontmatter(
	path: string,
	previousContent: string | null,
	nextContent: string,
): Omit<ValidationError, 'operationIndex'> | null {
	const nextFm = extractFrontmatterSpan(nextContent);
	if (!nextFm) return null;

	// If the note already had the exact same frontmatter before this edit,
	// do not block an unrelated body edit on pre-existing user quirks.
	const prevFm = previousContent !== null ? extractFrontmatterSpan(previousContent) : null;
	if (prevFm && prevFm.raw === nextFm.raw) return null;

	if (!nextFm.closed) {
		return {
			path,
			code: 'invalid_content',
			message: `Unclosed YAML frontmatter in "${path}": missing closing "---" delimiter.`,
		};
	}

	let blockScalarIndent: number | null = null;
	let openQuote: '"' | "'" | null = null;

	for (let idx = 0; idx < nextFm.bodyLines.length; idx++) {
		const line = nextFm.bodyLines[idx] ?? '';
		const lineNo = idx + 2; // 1-based line number in file (line 1 is opening ---)
		const trimmed = line.trim();

		if (blockScalarIndent !== null) {
			if (trimmed === '') continue;
			const indent = line.length - line.trimStart().length;
			if (indent > blockScalarIndent) continue;
			blockScalarIndent = null;
		}

		if (openQuote !== null) {
			// Multiline quoted scalar continues until an unescaped matching quote.
			const escaped = openQuote === '"' ? /\\./g : /''/g;
			const cleaned = line.replace(escaped, '');
			if (cleaned.includes(openQuote)) {
				openQuote = null;
			}
			continue;
		}

		if (trimmed === '' || trimmed.startsWith('#')) continue;

		if (/^\t/.test(line)) {
			return {
				path,
				code: 'invalid_content',
				message: `Invalid YAML frontmatter in "${path}" at line ${lineNo}: tabs are not allowed for indentation.`,
			};
		}

		const indent = line.length - line.trimStart().length;
		if (indent > 0) continue;

		// Top-level YAML lines in Obsidian frontmatter must be mapping keys (`key:` or `"key":`).
		const keyMatch = /^(?:[^:\s][^:]*|"[^"]+"|'[^']+')\s*:(.*)$/.exec(line);
		if (!keyMatch) {
			return {
				path,
				code: 'invalid_content',
				message: `Invalid YAML frontmatter in "${path}" at line ${lineNo}: expected a "key: value" entry.`,
			};
		}

		const rest = (keyMatch[1] ?? '').trim();
		if (/^[|>][+-]?\d*$/.test(rest)) {
			blockScalarIndent = indent;
		} else if (rest.startsWith('"')) {
			const tail = rest.slice(1).replace(/\\./g, '');
			if (!tail.includes('"')) openQuote = '"';
		} else if (rest.startsWith("'")) {
			const tail = rest.slice(1).replace(/''/g, '');
			if (!tail.includes("'")) openQuote = "'";
		}
	}

	return null;
}

function validateJsonOrCanvas(
	path: string,
	ext: string,
	nextContent: string,
): Omit<ValidationError, 'operationIndex'> | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(nextContent);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		return {
			path,
			code: 'invalid_content',
			message: `Invalid ${ext === 'canvas' ? 'Obsidian Canvas ' : ''}JSON in "${path}": ${reason}`,
		};
	}

	if (ext === 'canvas') {
		if (!isPlainObject(parsed)) {
			return {
				path,
				code: 'invalid_content',
				message: `Invalid Obsidian Canvas in "${path}": root value must be a JSON object.`,
			};
		}
		if ('nodes' in parsed && !Array.isArray(parsed.nodes)) {
			return {
				path,
				code: 'invalid_content',
				message: `Invalid Obsidian Canvas in "${path}": "nodes" must be an array.`,
			};
		}
		if ('edges' in parsed && !Array.isArray(parsed.edges)) {
			return {
				path,
				code: 'invalid_content',
				message: `Invalid Obsidian Canvas in "${path}": "edges" must be an array.`,
			};
		}
	}

	return null;
}

/**
 * Extracts unique Obsidian block IDs (`^block-id`) from Markdown body lines,
 * ignoring YAML frontmatter and fenced code blocks.
 */
export function extractBlockIds(markdown: string): string[] {
	const ids = new Set<string>();
	const lines = markdown.split(/\r?\n/);
	let inFrontmatter = false;
	let inFence: { marker: string; length: number } | null = null;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? '';
		const trimmed = line.trim();

		if (i === 0 && trimmed === '---') {
			inFrontmatter = true;
			continue;
		}
		if (inFrontmatter) {
			if (trimmed === '---' || trimmed === '...') inFrontmatter = false;
			continue;
		}

		const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
		if (fenceMatch && fenceMatch[1]) {
			const marker = fenceMatch[1].charAt(0);
			const length = fenceMatch[1].length;
			if (!inFence) {
				inFence = { marker, length };
			} else if (inFence.marker === marker && length >= inFence.length && trimmed === fenceMatch[1]) {
				inFence = null;
			}
			continue;
		}
		if (inFence) continue;

		const match = /(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*$/.exec(line);
		if (match && match[1]) {
			ids.add(match[1]);
		}
	}

	return [...ids];
}

/** Returns true when a Markdown document leaves a fenced code block unclosed at EOF. */
export function hasUnclosedCodeFence(markdown: string): boolean {
	const lines = markdown.split(/\r?\n/);
	let inFrontmatter = false;
	let inFence: { marker: string; length: number } | null = null;

	for (let i = 0; i < lines.length; i++) {
		const trimmed = (lines[i] ?? '').trim();
		if (i === 0 && trimmed === '---') {
			inFrontmatter = true;
			continue;
		}
		if (inFrontmatter) {
			if (trimmed === '---' || trimmed === '...') inFrontmatter = false;
			continue;
		}
		const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
		if (fenceMatch && fenceMatch[1]) {
			const marker = fenceMatch[1].charAt(0);
			const length = fenceMatch[1].length;
			if (!inFence) {
				inFence = { marker, length };
			} else if (inFence.marker === marker && length >= inFence.length && trimmed === fenceMatch[1]) {
				inFence = null;
			}
		}
	}

	return inFence !== null;
}

/**
 * Deterministic post-edit structural checks run by `ChangeSetValidator`.
 * Blocking errors feed directly back into the agent loop so invalid Canvas/JSON
 * or broken YAML frontmatter is fixed before reaching the user; non-blocking
 * warnings surface dropped `^block-id` anchors or unclosed code fences.
 */
export function inspectContentGuardrails(
	path: string,
	previousContent: string | null,
	nextContent: string,
): ContentGuardResult {
	const errors: Array<Omit<ValidationError, 'operationIndex'>> = [];
	const warnings: Array<Omit<ValidationWarning, 'operationIndex'>> = [];
	const ext = fileExtension(path);

	if (ext === 'canvas' || ext === 'json') {
		const jsonErr = validateJsonOrCanvas(path, ext, nextContent);
		if (jsonErr) errors.push(jsonErr);
		return { errors, warnings };
	}

	if (ext === 'md') {
		const yamlErr = validateYamlFrontmatter(path, previousContent, nextContent);
		if (yamlErr) errors.push(yamlErr);

		if (previousContent !== null) {
			const prevIds = extractBlockIds(previousContent);
			if (prevIds.length > 0) {
				const nextIdSet = new Set(extractBlockIds(nextContent));
				const dropped = prevIds.filter((id) => !nextIdSet.has(id));
				if (dropped.length > 0) {
					warnings.push({
						path,
						code: 'dropped_block_ids',
						message: `Edit to "${path}" removed existing Obsidian block ID(s): ${dropped.map((id) => `^${id}`).join(', ')}. Restore them if other notes link to or embed those blocks.`,
					});
				}
			}
		}

		const prevUnclosed = previousContent !== null && hasUnclosedCodeFence(previousContent);
		if (!prevUnclosed && hasUnclosedCodeFence(nextContent)) {
			warnings.push({
				path,
				code: 'unclosed_code_fence',
				message: `Edit to "${path}" left a fenced code block unclosed.`,
			});
		}
	}

	return { errors, warnings };
}
