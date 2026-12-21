/**
 * The slash commands to offer: `agy`'s list, kept up to date with the vault's
 * skills. `agy` lists skills when a conversation starts or loads, but finds a
 * skill added later when it is run, so a skill added, edited, or deleted in
 * the meantime is shown as it is on disk. Pure.
 */

/** A slash command or skill, without the leading "/". */
export interface SkillCommand {
	name: string;
	description: string;
}

/**
 * `agy`'s commands with the vault's skills as they are now: new ones added
 * after them, descriptions taken from disk, and vault skills deleted since
 * (`removed`) left out. A name `agy` lists that is no vault skill (a global
 * skill or built-in command) is kept as it is.
 */
export function mergeSkillCommands(
	agyCommands: readonly SkillCommand[],
	vaultSkills: readonly SkillCommand[],
	removed: ReadonlySet<string> = new Set(),
): SkillCommand[] {
	const onDisk = new Map(vaultSkills.map((skill) => [skill.name, skill]));
	const merged: SkillCommand[] = [];
	const seen = new Set<string>();
	for (const command of agyCommands) {
		if (seen.has(command.name)) continue;
		const skill = onDisk.get(command.name);
		if (!skill && removed.has(command.name)) continue;
		seen.add(command.name);
		merged.push(skill ? { name: command.name, description: skill.description || command.description } : command);
	}
	for (const skill of vaultSkills) {
		if (seen.has(skill.name)) continue;
		seen.add(skill.name);
		merged.push({ name: skill.name, description: skill.description });
	}
	return merged;
}
