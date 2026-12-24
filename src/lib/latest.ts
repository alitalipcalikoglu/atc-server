// Only the newest request of a loader counts. Folders clicked one after the other, an account
// changed twice: the slower earlier answer came last and was shown, and a target or a branch was
// picked from a list that belonged to something else (audit 2026-12-23).

export class Latest {
	#turn = 0;
	#stop: AbortController | null = null;

	/**
	 * Runs `ask` as the newest request: the one before it is aborted. Resolves to `{ value }`, or
	 * to null when a newer one started meanwhile: then neither its answer nor its error counts.
	 * The error of the newest request is thrown as it is.
	 */
	async run<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<{ value: T } | null> {
		const turn = ++this.#turn;
		this.#stop?.abort();
		const stop = new AbortController();
		this.#stop = stop;
		try {
			const value = await ask(stop.signal);
			return turn === this.#turn ? { value } : null;
		} catch (e) {
			if (turn !== this.#turn) return null;
			throw e;
		} finally {
			if (this.#stop === stop) this.#stop = null;
		}
	}

	/** Whether a request is on its way. */
	get busy(): boolean {
		return this.#stop !== null;
	}

	/** Nothing asked so far counts any more (the window closed, the field was emptied). */
	cancel(): void {
		this.#turn++;
		this.#stop?.abort();
		this.#stop = null;
	}
}
