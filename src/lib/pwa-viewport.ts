// The screen height for the installed app on iOS. There the window reports a shorter height once
// the keyboard has been open (on an iPhone Pro Max 873 px instead of 932, until the app is quit), and
// with `viewport-fit=cover` the small/dynamic viewport units leave out the safe areas: a window centred
// with `top: 50%` sits too high and the menu does not reach the bottom. The screen size does not
// change, so `--app-h` is taken from it; elsewhere the variable stays unset and `100dvh` applies.

/** The visible height in CSS pixels: iOS keeps `screen` in portrait terms whatever the orientation. */
export function appHeight(screenWidth: number, screenHeight: number, portrait: boolean): number {
	return portrait ? Math.max(screenWidth, screenHeight) : Math.min(screenWidth, screenHeight);
}

/** Keeps `--app-h` on the root element in step with the orientation; returns the clean-up. */
export function trackAppHeight(root: HTMLElement): () => void {
	const portrait = matchMedia('(orientation: portrait)');
	const apply = () => {
		// some versions report the screen without the status bar: the window is then the taller one
		const height = Math.max(
			appHeight(screen.width, screen.height, portrait.matches),
			window.innerHeight
		);
		root.style.setProperty('--app-h', `${height}px`);
	};
	apply();
	root.dataset.iosApp = '';
	portrait.addEventListener('change', apply);
	return () => {
		portrait.removeEventListener('change', apply);
		root.style.removeProperty('--app-h');
		delete root.dataset.iosApp;
	};
}
