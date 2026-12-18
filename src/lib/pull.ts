// Pull-to-refresh thresholds (installed app only): past 64 px the page data reloads, past 128 px
// the whole page. The finger travels twice as far as the counted distance.
export const PULL_REFRESH = 64;
export const PULL_RELOAD = 128;
const MAX = 160;

/** Counted distance for a finger movement (downwards positive), with resistance and a cap. */
export const pullDistance = (dy: number): number => (dy > 0 ? Math.min(MAX, dy / 2) : 0);

export function pullAction(distance: number): 'reload' | 'refresh' | null {
	if (distance >= PULL_RELOAD) return 'reload';
	if (distance >= PULL_REFRESH) return 'refresh';
	return null;
}
