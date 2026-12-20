// The measurements of one time range of a chart, fetched when the range is chosen. What is shown
// stays until the next answer is there, so nothing disappears or moves while it loads.
import { track } from '#lib/loading.svelte.js';
import type { MetricRow } from '#lib/components/app/MetricChart.svelte';

type Answer = { points: MetricRow[]; percent?: number | null; unmeasuredMs?: number };

export class RangeHistory<R extends string> {
	/** The range the user chose: the buttons follow it at once. */
	range = $state() as R;
	/** What is on the screen, with the range it belongs to; null before the first answer. */
	shown = $state.raw<(Answer & { range: R }) | null>(null);
	loading = $state(false);
	#latest = 0;

	constructor(first: R) {
		this.range = first;
	}

	/** `source` is the address without `range`; `fresh` drops what was shown (another record). */
	async load(source: string, range: R, fresh = false): Promise<void> {
		const mine = ++this.#latest;
		this.range = range;
		if (fresh) this.shown = null;
		this.loading = true;
		const answer = await track(fetch(`${source}?range=${range}`))
			.then(async (res): Promise<Answer> =>
				res.ok ? ((await res.json()) as Answer) : { points: [] }
			)
			.catch((): Answer => ({ points: [] }));
		// another range or record was chosen meanwhile: its own answer counts
		if (mine !== this.#latest) return;
		this.shown = { ...answer, range };
		this.loading = false;
	}
}
