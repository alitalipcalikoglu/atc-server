// The measurements of one time range of a chart, fetched when the range is chosen. What is shown
// stays until the next answer is there, so nothing disappears or moves while it loads.
import { getJson } from '#lib/get-json.js';
import { Latest } from '#lib/latest.js';
import { HIDDEN_GRACE_MS } from '#lib/sse-client.svelte.js';
import { whenVisible } from '#lib/visible.js';
import type { MetricRow } from '#lib/components/app/MetricChart.svelte';

type Answer<P> = {
	points: P[];
	percent?: number | null;
	unmeasuredMs?: number;
	assumedMs?: number;
	estimatedUntil?: string | null;
};

export class RangeHistory<R extends string, P = MetricRow> {
	/** The range the user chose: the buttons follow it at once. */
	range = $state() as R;
	/** What is on the screen, with the range it belongs to; null before the first answer. */
	shown = $state.raw<(Answer<P> & { range: R }) | null>(null);
	loading = $state(false);
	/** The last question got no answer; `shown` is still what came before it. */
	failed = $state(false);
	#asked = new Latest();
	/** What was asked for last, for `again()`. */
	#source: string | null = null;

	constructor(first: R) {
		this.range = first;
	}

	/** `source` is the address without `range`; `fresh` drops what was shown (another record). */
	async load(source: string, range: R, fresh = false): Promise<void> {
		this.#source = source;
		this.range = range;
		if (fresh) {
			this.shown = null;
			this.failed = false;
		}
		this.loading = true;
		// another range or record chosen meanwhile: its own answer counts (`Latest`)
		let got: { value: Answer<P> } | null;
		try {
			got = await this.#asked.run((signal) =>
				getJson<Answer<P>>(`${source}?range=${range}`, { signal })
			);
		} catch {
			// Not read is not "nothing measured": what is shown stays, and the card says that the
			// range could not be read. It became an empty chart that said there was no data.
			this.failed = true;
			this.loading = false;
			return;
		}
		if (!got) return;
		this.shown = { ...got.value, range };
		this.failed = false;
		this.loading = false;
	}

	/**
	 * Reads the range again once when a tab that was away is looked at again: the chart ended
	 * where the tab was left. Returns the stop function.
	 */
	watch(): () => void {
		return whenVisible(
			() => undefined,
			() => void this.again(),
			HIDDEN_GRACE_MS
		);
	}

	/** A new measurement, joined to what is shown; the next answer has it too. */
	add(range: R, join: (points: readonly P[]) => P[]): void {
		if (this.shown && this.shown.range !== range) return;
		this.shown = { ...this.shown, range, points: join(this.shown?.points ?? []) };
	}

	/** The same range once more: the card's refresh button, a tab that is looked at again. */
	async again(): Promise<void> {
		if (this.#source !== null) await this.load(this.#source, this.range);
	}
}
