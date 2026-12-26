interface FileRead {
	mtime: number;
	/** The model has seen all of the file as it was at `mtime`, not only its outline or a section. */
	whole: boolean;
}

/** When the model last read each file in a session, by the path the read resolved to. */
export class ReadTracker {
	private reads = new Map<string, FileRead>();

	record(path: string, mtime: number, whole: boolean): void {
		const last = this.reads.get(path);
		// A look at part of the file adds nothing to a whole read, unless the file has changed since. One that started
		// before the whole read can finish after it, so the whole read's own time stays.
		if (!whole && last?.whole && mtime <= last.mtime) return;
		this.reads.set(path, { mtime, whole });
	}

	mtime(path: string): number | undefined {
		return this.reads.get(path)?.mtime;
	}

	/** The same, when the model has seen all of the file as it was then. */
	wholeMtime(path: string): number | undefined {
		const read = this.reads.get(path);
		return read?.whole ? read.mtime : undefined;
	}

	clear(): void {
		this.reads.clear();
	}
}
