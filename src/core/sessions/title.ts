const MAX_TITLE_CHARS = 60;

export function buildTitleGenerationPrompt(userText: string, agentText: string): string {
	const userSample = userText.replace(/\s+/g, ' ').trim().slice(0, 600);
	const agentSample = agentText.replace(/\s+/g, ' ').trim().slice(0, 600);
	return `Create a concise 3 to 7 word title summarizing this conversation in the same language as the user's message. Output ONLY the plain title text with no quotes, markdown, or trailing punctuation.

User: ${userSample}
Assistant: ${agentSample}`;
}

export function cleanGeneratedTitle(raw: string): string | null {
	let cleaned = raw.trim();
	if (!cleaned) return null;
	// Keep first non-empty line only
	cleaned = cleaned.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
	cleaned = cleaned
		.replace(/^#{1,6}\s+/, '')
		.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
		.replace(/[.!?。！？:：]+$/, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned) return null;
	if (cleaned.length > MAX_TITLE_CHARS) {
		cleaned = `${cleaned.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
	}
	return cleaned;
}

/**
 * Escapes unescaped `|` inside `[[wikilink|alias]]` on Markdown table rows
 * so Obsidian does not split a linked alias across adjacent table columns.
 */
export function escapeWikilinkPipesInTables(markdown: string): string {
	if (!markdown.includes('|') || !markdown.includes('[[')) return markdown;
	const lines = markdown.split('\n');
	let inFence = false;
	const out: string[] = [];

	for (const line of lines) {
		const trimmed = line.trimStart();
		if (/^(`{3,}|~{3,})/.test(trimmed)) {
			inFence = !inFence;
			out.push(line);
			continue;
		}
		if (inFence || !trimmed.startsWith('|')) {
			out.push(line);
			continue;
		}
		out.push(
			line.replace(/\[\[([^\]\n]+)\]\]/g, (full, inner: string) => {
				if (!inner.includes('|') || inner.includes('\\|')) return full;
				return `[[${inner.replace(/\|/g, '\\|')}]]`;
			}),
		);
	}
	return out.join('\n');
}
