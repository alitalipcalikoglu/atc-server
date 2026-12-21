import * as m from '#lib/paraglide/messages.js';

/** Names in a line of text: the first `max`, then how many more, so hundreds never fill the page. */
export function shortList(names: readonly string[], max = 10): string {
	if (names.length <= max) return names.join(', ');
	return m.list_and_more({ list: names.slice(0, max).join(', '), count: names.length - max });
}
