/**
 * Plans which Obsidian commands to add or remove so there is one "Run /name"
 * command per advertised slash command or skill (pure, so it is unit-testable).
 */

/** Obsidian command id for a slash command (`:` is not used in ids). */
export function slashCommandId(name: string): string {
	return `run-${name.replace(/[^\w-]/g, '-')}`;
}

export interface SlashCommandSyncPlan {
	remove: string[];
	add: { id: string; name: string }[];
}

/** `registered`: command id → slash command name, as added before. */
export function planSlashCommandSync(
	registered: ReadonlyMap<string, string>,
	names: readonly string[],
): SlashCommandSyncPlan {
	const wanted = new Map<string, string>();
	for (const name of names) {
		const id = slashCommandId(name);
		if (!wanted.has(id)) wanted.set(id, name);
	}
	const remove = [...registered]
		.filter(([id, name]) => wanted.get(id) !== name)
		.map(([id]) => id);
	const add = [...wanted]
		.filter(([id, name]) => registered.get(id) !== name)
		.map(([id, name]) => ({ id, name }));
	return { remove, add };
}
