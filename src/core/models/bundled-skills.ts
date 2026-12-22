/**
 * Skills that come with Antidian. `agy` reads skills from the `skills` folder
 * of its data directory, so they are put there rather than in the vault: they
 * work in every vault without adding files to it, stay out of the user's own
 * `agy` CLI, and a vault skill with the same name takes their place.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SKILL_FILENAME } from '../skills/vault-skills';

export interface BundledSkill {
	/** Folder name; the same as the `name` in its frontmatter. */
	name: string;
	/** The whole SKILL.md. */
	content: string;
}

export function bundledSkillsDir(appDataDir: string, homeDir: string = os.homedir()): string {
	return path.join(homeDir, '.gemini', appDataDir, 'skills');
}

/**
 * Writes the skills whose file is missing or differs from this version's.
 * Never throws: the agent still works without them.
 */
export function installBundledSkills(
	skills: readonly BundledSkill[],
	appDataDir: string,
	homeDir: string = os.homedir(),
): void {
	for (const { name, content } of skills) {
		try {
			const dir = path.join(bundledSkillsDir(appDataDir, homeDir), name);
			const file = path.join(dir, SKILL_FILENAME);
			if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) continue;
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(file, content);
		} catch (err) {
			console.warn(`[Antidian] Could not install the "${name}" skill`, err);
		}
	}
}
