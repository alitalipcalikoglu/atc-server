// Global loading state: SvelteKit navigations are read from `$app/state` by the loader itself;
// everything else the user starts (action posts, tracked reads) goes through `track()`. Timer
// refreshes and keystroke streams stay quiet by not calling it.

import { untrack } from 'svelte';

let pending = $state(0);
// a request started from an effect must not make that effect depend on the counter it changes
const add = (n: number) => untrack(() => (pending += n));

export const loading = {
	get pending() {
		return pending;
	}
};

/** Starts a tracked piece of work that is not one promise (a form post and its data refresh); call the result once when it ends. */
export function begin(): () => void {
	add(1);
	let ended = false;
	return () => {
		if (ended) return;
		ended = true;
		add(-1);
	};
}

export async function track<T>(work: Promise<T>): Promise<T> {
	add(1);
	try {
		return await work;
	} finally {
		add(-1);
	}
}
