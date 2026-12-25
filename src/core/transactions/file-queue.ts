/** Runs tasks on the same file one after another. Tasks on different files don't wait for each other. */
export class FileQueue {
	/** Path → when its last queued task has finished. */
	private tails = new Map<string, Promise<void>>();

	run<T>(paths: string | readonly string[], task: () => Promise<T>): Promise<T> {
		const files = typeof paths === 'string' ? [paths] : [...new Set(paths)];
		const result = Promise.all(files.map((path) => this.tails.get(path) ?? Promise.resolve())).then(task);
		// A failed task does not hold up the next one.
		const tail = result.then(
			() => undefined,
			() => undefined,
		);
		for (const path of files) this.tails.set(path, tail);
		void tail.then(() => {
			for (const path of files) {
				if (this.tails.get(path) === tail) this.tails.delete(path);
			}
		});
		return result;
	}
}
