// Client errors: page data given up on purpose (src/lib/nav-abort.ts) is not an error; every
// other one is logged as SvelteKit does by default.
import type { HandleClientError } from '@sveltejs/kit/hooks';
import { givenUp } from '#lib/nav-abort.js';

export const handleError: HandleClientError = (caught) => {
	if (caught.kind === 'unknown' && givenUp(caught.error)) return;
	if (caught.kind === 'unknown') console.error(caught.error);
};
