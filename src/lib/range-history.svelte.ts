// The measurements of one time range of a chart, fetched when the range is chosen. What is shown
// stays until the next answer is there, so nothing disappears or moves while it loads.
import { Latest } from '#lib/latest.js';
import { track } from '#lib/loading.svelte.js';
import { HIDDEN_GRACE_MS } from '#lib/sse-client.svelte.js';
import { whenVisible } from '#lib/visible.js';
import type { MetricRow } from '#lib/components/app/MetricChart.svelte';

type Answer = { points: MetricRow[]; percent?: number | null; unmeasuredMs?: number };

export class RangeHistory<R extends string> {
	/** The range the user chose: the buttons follow it at once. */
	range = $state() as R;
	/** What is on the screen, with the range it belongs to; null before the first answer. */
	shown = $state.raw<(Answer & { range: R }) | null>(null);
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
		let got: { value: Answer } | null;
		try {
			got = await this.#asked.run(async (signal) => {
				const res = await track(fetch(`${source}?range=${range}`, { signal }));
				if (!res.ok) throw new Error(String(res.status));
				return (await res.json()) as Answer;
			});
		} catch {
			// Not read is not "nothing measured": what is shown stays, and the card says that the
			// range could not be read. It became an empty chart that said there was no data
			// (audit 2026-12-23).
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

	/** The same range once more: the card's refresh button, a tab that is looked at again. */
	async again(): Promise<void> {
		if (this.#source !== null) await this.load(this.#source, this.range);
	}
}
