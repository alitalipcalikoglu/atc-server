// Global loading state: SvelteKit navigations are read from `$app/state` by the loader itself;
// everything else the user starts (action posts, tracked reads) goes through `track()`. Timer
// refreshes and keystroke streams stay quiet by not calling it.

let pending = $state(0);

export const loading = {
	get pending() {
		return pending;
	}
};

export async function track<T>(work: Promise<T>): Promise<T> {
	pending += 1;
	try {
		return await work;
	} finally {
		pending -= 1;
	}
}
