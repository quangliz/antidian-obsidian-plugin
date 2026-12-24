import { App, Notice, TFolder, type TAbstractFile } from 'obsidian';
import {
	IGNORE_EVERYTHING,
	IGNORE_FILE,
	IgnoreRules,
	followRenames,
	type IgnoreMatcher,
	type PathRename,
} from '../../core/ignore';

/** Brings rules up to date with files that were just renamed or moved. */
type FollowRenames = (rules: string) => string;

/**
 * The vault's `.antidianignore`. Obsidian does not index dot files or report
 * their changes, so `refresh` checks the file on disk: before each turn and
 * tool call, and when the window gets focus. Nor does it update paths in the
 * file as it does links in notes: `renamed` does.
 */
export class ObsidianIgnoreFile implements IgnoreMatcher {
	private readonly app: App;
	private readonly onChange: () => void;
	private rules = new IgnoreRules();
	/** Which version of the file `rules` came from. */
	private version: string | null = null;
	/** Renames the file does not follow yet. */
	private renames: PathRename[] = [];
	/** Settles once the file follows the renames reported so far. */
	private following: Promise<void> = Promise.resolve();
	private readonly editors = new Set<(follow: FollowRenames) => void>();

	/** `onChange` runs after other rules took effect. */
	constructor(app: App, onChange: () => void = () => {}) {
		this.app = app;
		this.onChange = onChange;
	}

	ignores(path: string): boolean {
		return this.rules.ignores(path);
	}

	/** For an action on a file the user picked: says why and returns true when the file is ignored. */
	refuses(path: string | undefined): boolean {
		if (!path || !this.ignores(path)) return false;
		new Notice(`"${path}" is excluded by ${IGNORE_FILE}, so Antidian does not send it to the agent.`);
		return true;
	}

	async read(): Promise<string> {
		const { adapter } = this.app.vault;
		return (await adapter.exists(IGNORE_FILE)) ? adapter.read(IGNORE_FILE) : '';
	}

	async save(text: string): Promise<void> {
		const { adapter } = this.app.vault;
		await this.following;
		if (!text.trim() && !(await adapter.exists(IGNORE_FILE))) return;
		await adapter.write(IGNORE_FILE, text);
		this.version = null;
		await this.refresh();
	}

	/** For every file and folder renamed or moved in the vault: the rules that name it follow. */
	renamed(file: TAbstractFile, oldPath: string): void {
		this.renames.push({ from: oldPath, to: file.path, folder: file instanceof TFolder });
		// A folder reports every file in it too: one update for all of them.
		if (this.renames.length === 1) this.following = this.following.then(() => this.followRenames());
	}

	/** Lets an open editor of the rules follow renames in its unsaved text. Returns how to stop. */
	onRenames(editor: (follow: FollowRenames) => void): () => void {
		this.editors.add(editor);
		return () => this.editors.delete(editor);
	}

	/** Loads the rules again if the file changed. */
	async refresh(): Promise<void> {
		let followed: Promise<void>;
		do {
			followed = this.following;
			await followed;
			await this.load();
		} while (followed !== this.following);
	}

	private async followRenames(): Promise<void> {
		const { vault } = this.app;
		const renames = this.renames;
		this.renames = [];
		const paths = vault.getAllLoadedFiles().map((f) => ({ path: f.path, folder: f instanceof TFolder }));
		const follow: FollowRenames = (rules) => followRenames(rules, renames, paths);
		for (const editor of this.editors) editor(follow);
		try {
			const text = await this.read();
			const updated = follow(text);
			if (updated === text) return;
			// Before writing, so the files stay hidden even if that fails.
			this.rules = new IgnoreRules(updated);
			await vault.adapter.write(IGNORE_FILE, updated);
			this.version = null;
			await this.load();
			new Notice(`Updated ${IGNORE_FILE} to follow the new path.`);
		} catch (err) {
			console.error(`Antidian: could not update ${IGNORE_FILE}`, err);
			new Notice(`Could not update ${IGNORE_FILE} for the files you renamed. Check it in the settings.`);
		}
	}

	private async load(): Promise<void> {
		const { adapter } = this.app.vault;
		let version = 'unreadable';
		let rules: IgnoreRules;
		try {
			const stat = await adapter.stat(IGNORE_FILE);
			version = stat ? `${stat.mtime}:${stat.size}` : 'missing';
			if (version === this.version) return;
			rules = new IgnoreRules(stat ? await adapter.read(IGNORE_FILE) : '');
		} catch (err) {
			// The user meant to hide something: without the rules, hide everything.
			if (this.version === 'unreadable') return;
			version = 'unreadable';
			rules = new IgnoreRules(IGNORE_EVERYTHING);
			console.error(`Antidian: could not read ${IGNORE_FILE}`, err);
			new Notice(`Could not read ${IGNORE_FILE}. Antidian hides every note from the agent until it can.`);
		}
		this.version = version;
		this.rules = rules;
		this.onChange();
	}
}
