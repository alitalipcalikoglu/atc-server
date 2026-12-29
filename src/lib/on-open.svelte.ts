// Data a window needs only while it is open: asked for when it opens, and again when the page
// behind it loaded its own data again. What was there stays until the new answer is.
import { getJson } from '#lib/get-json.js';
import { Latest } from '#lib/latest.js';

export class OnOpen<T> {
	value = $state.raw<T | null>(null);
	/** The last question got no answer; `value` is what came before, if anything. */
	failed = $state(false);
	readonly #url: string;
	readonly #asked = new Latest();

	constructor(url: string) {
		this.#url = url;
	}

	/** Nobody waits for the answer any more: the work behind it ends too. */
	stop(): void {
		this.#asked.cancel();
	}

	async load(): Promise<void> {
		try {
			const got = await this.#asked.run((signal) => getJson<T>(this.#url, { signal }));
			if (!got) return;
			this.value = got.value;
			this.failed = false;
		} catch {
			this.failed = true;
		}
	}
}
