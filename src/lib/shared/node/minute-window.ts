// Durations of one kind (page requests, agent calls, time an op waited for a slot) over the last
// full minute: their count and percentiles. At most CAP values are kept per minute (a sample of
// them past that), so a burst of requests cannot grow the memory.
const CAP = 5_000;
const windows = new Set<MinuteWindow>();

export type MinuteFigures = { n: number; p50: number | null; p95: number | null };

export class MinuteWindow {
	#values: number[] = [];
	#seen = 0;
	#last: MinuteFigures = { n: 0, p50: null, p95: null };

	constructor() {
		windows.add(this);
	}

	add(ms: number): void {
		this.#seen++;
		if (this.#values.length < CAP) this.#values.push(ms);
		else {
			// reservoir sampling: every value of the minute has the same chance to be kept
			const i = Math.floor(Math.random() * this.#seen);
			if (i < CAP) this.#values[i] = ms;
		}
	}

	/** Ends the minute: its figures become `lastMinute`, a new one starts. */
	roll(): void {
		const v = this.#values.sort((a, b) => a - b);
		const at = (p: number): number | null => {
			const x = v[Math.min(v.length - 1, Math.floor(p * v.length))];
			return x === undefined ? null : Math.round(x * 10) / 10;
		};
		this.#last = { n: this.#seen, p50: at(0.5), p95: at(0.95) };
		this.#values = [];
		this.#seen = 0;
	}

	get lastMinute(): MinuteFigures {
		return this.#last;
	}
}

/** Ends the minute of every window (the self-usage timer calls it once a minute). */
export function rollMinuteWindows(): void {
	for (const w of windows) w.roll();
}
