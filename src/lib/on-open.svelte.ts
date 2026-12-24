// Data a window needs only while it is open: asked for when it opens, and again when the page
// behind it loaded its own data again. What was there stays until the new answer is.
import { Latest } from '#lib/latest.js';
import { track } from '#lib/loading.svelte.js';

export class OnOpen<T> {
	value = $state.raw<T | null>(null);
	/** The last question got no answer; `value` is what came before, if anything. */
	failed = $state(false);
	readonly #url: string;
	readonly #asked = new Latest();

	constructor(url: string) {
		this.#url = url;
	}

	async load(): Promise<void> {
		try {
			const got = await this.#asked.run(async (signal) => {
				const res = await track(fetch(this.#url, { signal }));
				if (!res.ok) throw new Error(String(res.status));
				return (await res.json()) as T;
			});
			if (!got) return;
			this.value = got.value;
			this.failed = false;
		} catch {
			this.failed = true;
		}
	}
}
