// Background tabs do no periodic work: a timer started through here runs only while the page is
// visible, and runs once at once when the page comes back so nothing shown is stale.

const hidden = (): boolean => typeof document !== 'undefined' && document.hidden;

/**
 * Calls `fn` every `ms` while the page is visible. Returns the stop function (an `$effect`
 * cleanup). `fn` runs at once when a hidden page becomes visible again.
 */
export function everyVisible(fn: () => void, ms: number): () => void {
	let timer: ReturnType<typeof setInterval> | undefined;
	const start = () => {
		if (timer === undefined && !hidden()) timer = setInterval(fn, ms);
	};
	const pause = () => {
		clearInterval(timer);
		timer = undefined;
	};
	const onchange = () => {
		if (hidden()) pause();
		else if (timer === undefined) {
			fn();
			start();
		}
	};
	start();
	document.addEventListener('visibilitychange', onchange);
	return () => {
		pause();
		document.removeEventListener('visibilitychange', onchange);
	};
}

/**
 * Calls `fn` once, `ms` from now, or when the page shows again if it is hidden then: the next
 * question of a chain of them (ask, wait for the answer, ask again) is not asked from a tab nobody
 * looks at. Returns the cancel function.
 */
export function laterVisible(fn: () => void, ms: number): () => void {
	let done = false;
	const run = () => {
		if (done) return;
		if (hidden()) return;
		done = true;
		document.removeEventListener('visibilitychange', run);
		fn();
	};
	const timer = setTimeout(() => {
		document.addEventListener('visibilitychange', run);
		run();
	}, ms);
	return () => {
		done = true;
		clearTimeout(timer);
		document.removeEventListener('visibilitychange', run);
	};
}

/**
 * Calls `onHidden` once the page has stayed hidden for `graceMs` (a quick tab switch keeps a live
 * stream open), and `onVisible` when it shows again after that. Returns the stop function.
 */
export function whenVisible(
	onHidden: () => void,
	onVisible: () => void,
	graceMs: number
): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let away = false;
	const onchange = () => {
		clearTimeout(timer);
		if (hidden())
			timer = setTimeout(() => {
				away = true;
				onHidden();
			}, graceMs);
		else if (away) {
			away = false;
			onVisible();
		}
	};
	document.addEventListener('visibilitychange', onchange);
	return () => {
		clearTimeout(timer);
		document.removeEventListener('visibilitychange', onchange);
	};
}
