// What a window does at every opening: a form anew, a list read again. `fn` may read and write any
// state; only the opening itself makes it run.
import { untrack } from 'svelte';

/**
 * @param opened what opens the window: a flag, or the object it is about
 * @param closed runs when it closes, or its page goes away: work nobody waits for is given up
 */
export function whenOpened<T>(
	opened: () => T | null | undefined | false,
	fn: (of: T) => void,
	closed?: () => void
): void {
	$effect(() => {
		const of = opened();
		if (!of) return;
		untrack(() => fn(of));
		return closed;
	});
}
