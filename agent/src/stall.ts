// Work without a time limit that has stopped going on: a dump may take hours, but one that has
// brought nothing new for a long while waits for something that may never come (a lock, a database
// that hangs), and held the whole backup with it.

/**
 * Calls `onStall` once when nothing new was `seen` for `ms`; `null`: never. The count that is told
 * may repeat itself: only a higher one is news.
 */
export function stallWatch(
	ms: number | undefined,
	onStall: () => void
): { seen(count: number): void; over(): void } {
	if (ms === undefined) return { seen: () => undefined, over: () => undefined };
	let most = 0;
	let timer: NodeJS.Timeout | null = null;
	const wait = (): void => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(onStall, ms);
		timer.unref();
	};
	wait();
	return {
		seen(count) {
			if (count <= most) return;
			most = count;
			if (timer) wait();
		},
		over() {
			if (timer) clearTimeout(timer);
			timer = null;
		}
	};
}

export const stalledFor = (ms: number): string =>
	`nothing came for ${ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`}`;
