// A list search that runs on the server: the query goes into the address (`q`) after a short pause in
// typing, one request per pause; Enter searches at once. The shown list stays until the new one comes.
import { untrack } from 'svelte';
import { goto } from '$app/navigation';
import { page } from '$app/state';

export class UrlSearch {
	query = $state('');
	#timer: ReturnType<typeof setTimeout> | undefined;
	#href: (q: string) => string;

	/** `href`: the address of the list for a query; created while a component starts. */
	constructor(href: (q: string) => string) {
		this.#href = href;
		this.query = page.url.searchParams.get('q') ?? '';
		$effect(() => {
			void this.query;
			untrack(() => this.search());
		});
		$effect(() => () => clearTimeout(this.#timer));
	}

	search(now = false): void {
		clearTimeout(this.#timer);
		const q = this.query.trim();
		if (q === (page.url.searchParams.get('q') ?? '').trim()) return;
		this.#timer = setTimeout(
			() => void goto(this.#href(q), { reset: false, replace: true }),
			now ? 0 : 300
		);
	}
}
