import { redirect } from '@sveltejs/kit';
import { GONE } from '#lib/gone.js';
import { localizeHref } from '#lib/paraglide/runtime.js';

/** Sends who asked for a record that is not there to its list, which says so. */
export function goneTo(list: `/${string}`): never {
	redirect(303, localizeHref(`${list}${list.includes('?') ? '&' : '?'}${GONE}=1`));
}
