// The lines of a log that can follow its source live: the app log, the container log and the
// journal keep them here.
//
// - A page whose data is loaded again for something unrelated (a deploy elsewhere, a container
//   that stopped) handed the viewer "new" lines: it replaced what the stream had brought and
//   switched the live following off by itself (audit 2026-12-23). While live, loaded lines replace
//   the list only for another record or filter (`key`), or when the log was cleared.
// - Every line of a busy log copied the whole list and scrolled the pane again (audit
//   2026-12-23). Lines that come within one frame are added together, and the limit is here.

/** Whether lines loaded with the page take the place of what is shown. */
export function replaces(s: {
	live: boolean;
	key: string;
	shownKey: string | null;
	/** How many lines were loaded; null when they could not be read. */
	loaded: number | null;
}): boolean {
	if (!s.live || s.key !== s.shownKey) return true;
	// read and empty: the log was cleared while it was followed
	return s.loaded === 0;
}

/** `rows` with `added` at its end, cut from the start to `max`. */
export function withAdded<Row>(rows: readonly Row[], added: readonly Row[], max: number): Row[] {
	const all = [...rows, ...added];
	return all.length > max ? all.slice(all.length - max) : all;
}

const nextFrame = (run: () => void): (() => void) => {
	if (typeof requestAnimationFrame === 'function') {
		const id = requestAnimationFrame(run);
		return () => cancelAnimationFrame(id);
	}
	const id = setTimeout(run, 16);
	return () => clearTimeout(id);
};

export class LiveLines<Row> {
	rows = $state.raw<Row[]>([]);
	live = $state(false);
	readonly #max: number;
	#key: string | null = null;
	#waiting: Row[] = [];
	#cancel: (() => void) | null = null;
	/** What is shown belongs to the connection before; the next lines take its place. */
	#stale = false;

	constructor(max: number) {
		this.#max = max;
	}

	/**
	 * Lines loaded with the page (`null`: they could not be read). `live`: whether the following
	 * is on afterwards, when they are taken. Returns whether they were.
	 */
	load(key: string, rows: Row[] | null, live = false): boolean {
		if (!replaces({ live: this.live, key, shownKey: this.#key, loaded: rows?.length ?? null }))
			return false;
		this.#dropWaiting();
		this.#stale = false;
		this.#key = key;
		this.rows = rows ?? [];
		this.live = live;
		return true;
	}

	/** A line of the stream: shown with the others of its frame. */
	add(row: Row): void {
		this.#waiting.push(row);
		// a tab in the background gets no frames: what waits is bounded like what is shown
		if (this.#waiting.length > this.#max) this.#waiting.splice(0, this.#waiting.length - this.#max);
		this.#cancel ??= nextFrame(() => this.flush());
	}

	/**
	 * The stream is about to send its recent lines again (a new connection): they take the place
	 * of what is shown when the first of them comes. Until then the pane keeps its lines.
	 */
	renew(): void {
		this.#dropWaiting();
		this.#stale = true;
	}

	/** Shows now what waits for its frame (the stream ended, or nothing came for a while). */
	flush(): void {
		this.#cancel?.();
		this.#cancel = null;
		if (!this.#stale && this.#waiting.length === 0) return;
		const added = this.#waiting;
		this.#waiting = [];
		this.rows = withAdded(this.#stale ? [] : this.rows, added, this.#max);
		this.#stale = false;
	}

	#dropWaiting(): void {
		this.#cancel?.();
		this.#cancel = null;
		this.#waiting = [];
	}
}
