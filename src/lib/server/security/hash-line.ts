// A line for work that takes memory and a core for a moment (a password hash): so many run at
// once, so many wait, anything more is refused at once. Each kind of password has a line of its
// own, so a flood at one of them is never in front of the other.
export type HashLineOptions = {
	/** Hashes that run at once. */
	slots: number;
	/** How many wait in line; one more is refused. */
	queue: number;
	/** The line of those who go ahead of the others (`first`); without it nobody goes ahead. */
	firstQueue?: number;
	/** How long one waits at most. */
	waitMs: number;
	/** What a refused one is told. */
	busy: () => Error;
};

type Waiting = { go: () => void; timer: NodeJS.Timeout; first: boolean };

export class HashLine {
	private running = 0;
	private readonly waiting: Waiting[] = [];

	constructor(private readonly options: HashLineOptions) {}

	/** How many run and wait now (tests, health). */
	get load(): { running: number; waiting: number } {
		return { running: this.running, waiting: this.waiting.length };
	}

	private release(): void {
		const next = this.waiting.shift();
		if (next) {
			clearTimeout(next.timer);
			next.go();
		} else this.running--;
	}

	/** Runs `work` in a slot, waiting in line when they are all taken. */
	async run<T>(
		work: () => Promise<T>,
		{ waitMs = this.options.waitMs, first = false }: { waitMs?: number; first?: boolean } = {}
	): Promise<T> {
		const { slots, queue, firstQueue = 0, busy } = this.options;
		if (this.running < slots) this.running++;
		else {
			const ahead = this.waiting.filter((w) => w.first === first).length;
			if (ahead >= (first ? firstQueue : queue)) throw busy();
			await new Promise<void>((resolve, reject) => {
				const entry: Waiting = {
					first,
					go: resolve,
					timer: setTimeout(() => {
						this.waiting.splice(this.waiting.indexOf(entry), 1);
						reject(busy());
					}, waitMs)
				};
				// behind those that came first with the same right
				const at = first ? this.waiting.findIndex((w) => !w.first) : -1;
				if (at >= 0) this.waiting.splice(at, 0, entry);
				else this.waiting.push(entry);
			});
		}
		try {
			return await work();
		} finally {
			this.release();
		}
	}
}
