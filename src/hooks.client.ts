// Client errors: page data given up on purpose (src/lib/nav-abort.ts) is not an error; every
// other one is logged as SvelteKit does by default.
import type { HandleClientError } from '@sveltejs/kit/hooks';

const givenUp = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

export const handleError: HandleClientError = (caught) => {
	if (caught.kind === 'unknown' && givenUp(caught.error)) return;
	if (caught.kind === 'unknown') console.error(caught.error);
};
