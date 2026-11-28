/**
 * Turns a conversation into a Markdown note. Pure: the caller picks the folder,
 * resolves note paths, and writes the file.
 */

export interface ConversationTurn {
	userText: string;
	agentText?: string;
	/** Vault paths the turn read or wrote. */
	notes?: string[];
}

export interface ConversationNoteInput {
	sessionId?: string;
	savedAt: Date;
	turns: ConversationTurn[];
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Local `YYYY-MM-DDTHH:mm`, the format Obsidian's date-time property uses. */
export function localDateTime(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `[[Folder/Note|Note]]`; non-note files keep their extension. */
export function wikilinkFor(path: string): string {
	const target = path.replace(/\.md$/i, '');
	const name = target.split('/').pop() || target;
	return target === name ? `[[${target}]]` : `[[${target}|${name}]]`;
}

/** Quotes text as the body of a callout, keeping its line breaks. */
function calloutBody(text: string): string {
	return text
		.trim()
		.split('\n')
		.map((line) => (line.trim() ? `> ${line}` : '>'))
		.join('\n');
}

export function buildConversationNote(input: ConversationNoteInput): string {
	const lines: string[] = ['---', `created: ${localDateTime(input.savedAt)}`];
	if (input.sessionId) lines.push(`antidian-session: ${input.sessionId}`);
	lines.push('---', '');

	const notes = new Set<string>();
	for (const turn of input.turns) {
		if (turn.userText.trim()) {
			lines.push('> [!question] You', calloutBody(turn.userText), '');
		}
		lines.push(turn.agentText?.trim() || '*No reply.*', '');
		for (const path of turn.notes ?? []) notes.add(path);
	}

	if (notes.size > 0) {
		lines.push('## Notes used', '', ...[...notes].map((path) => `- ${wikilinkFor(path)}`), '');
	}
	return `${lines.join('\n').trimEnd()}\n`;
}

const MAX_TITLE_CHARS = 80;

/** A title for the note: the conversation's, else its first message. */
export function conversationTitle(title: string | undefined, turns: ConversationTurn[]): string {
	const fromTitle = title?.trim();
	if (fromTitle) return fromTitle;
	const first = turns.find((t) => t.userText.trim())?.userText.trim().split('\n')[0];
	return first || 'Conversation';
}

/** `<title> YYYY-MM-DD HHmm.md`, without characters file names or links can't hold. */
export function conversationFileName(title: string, savedAt: Date): string {
	let clean = title
		.replace(/[\\/:*?"<>|#^[\]]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '');
	if (clean.length > MAX_TITLE_CHARS) clean = clean.slice(0, MAX_TITLE_CHARS).trimEnd();
	const stamp = `${savedAt.getFullYear()}-${pad(savedAt.getMonth() + 1)}-${pad(savedAt.getDate())} ${pad(savedAt.getHours())}${pad(savedAt.getMinutes())}`;
	return `${clean || 'Conversation'} ${stamp}.md`;
}
