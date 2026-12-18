// Client side of the installable panel: the waiting new version ("Reload" banner), the browser's
// install prompt, standalone detection and the icon badge. `startPwa()` runs once in the root
// layout; components read `pwa`.
import { trackAppHeight } from '#lib/pwa-viewport.js';

type InstallPrompt = Event & {
	prompt: () => Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};
type BadgeNavigator = Navigator & {
	setAppBadge?: (n?: number) => Promise<void>;
	clearAppBadge?: () => Promise<void>;
	standalone?: boolean;
};

let updateReady = $state(false);
let installPrompt = $state.raw<InstallPrompt | null>(null);
let installed = $state(false);
let standalone = $state(false);
let ios = $state(false);
let secure = $state(true);
let started = false;
let reloading = false;
let registration: ServiceWorkerRegistration | null = null;

export const pwa = {
	/** A new version is installed and waits for the user's reload. */
	get updateReady() {
		return updateReady;
	},
	/** The browser offered to install the panel (Chromium on HTTPS). */
	get canInstall() {
		return installPrompt !== null;
	},
	/** Open as an installed app, or installed from this page just now. */
	get installed() {
		return installed || standalone;
	},
	get standalone() {
		return standalone;
	},
	get ios() {
		return ios;
	},
	/** HTTPS or localhost: installing, updates and push need it. */
	get secure() {
		return secure;
	},
	/** Shows the browser's install dialog; true when the user accepted. */
	async install(): Promise<boolean> {
		const p = installPrompt;
		if (!p) return false;
		installPrompt = null;
		await p.prompt();
		const { outcome } = await p.userChoice;
		if (outcome === 'accepted') installed = true;
		return outcome === 'accepted';
	},
	/** Lets the waiting version take over; the page reloads when it does. */
	applyUpdate(): void {
		const waiting = registration?.waiting;
		if (!waiting) {
			location.reload();
			return;
		}
		reloading = true;
		waiting.postMessage({ type: 'skip-waiting' });
	},
	/** Number on the installed app's icon; 0 clears it. */
	setBadge(n: number): void {
		const nav = navigator as BadgeNavigator;
		if (!nav.setAppBadge || !nav.clearAppBadge) return;
		void (n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge()).catch(() => undefined);
	}
};

function watch(reg: ServiceWorkerRegistration): void {
	registration = reg;
	// a worker already waiting from an earlier visit; with no controller it is the first install
	if (reg.waiting && navigator.serviceWorker.controller) updateReady = true;
	reg.addEventListener('updatefound', () => {
		const next = reg.installing;
		next?.addEventListener('statechange', () => {
			if (next.state === 'installed' && navigator.serviceWorker.controller) updateReady = true;
		});
	});
}

/** Starts listening once; returns the cleanup for the root layout. */
export function startPwa(): () => void {
	if (started) return () => undefined;
	started = true;
	const nav = navigator as BadgeNavigator;
	const standaloneQuery = matchMedia('(display-mode: standalone)');
	const readStandalone = () => (standalone = standaloneQuery.matches || nav.standalone === true);
	readStandalone();
	standaloneQuery.addEventListener('change', readStandalone);
	ios =
		/iPad|iPhone|iPod/.test(navigator.userAgent) ||
		(navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
	secure = window.isSecureContext;
	// iOS reports a short window in the installed app once the keyboard was open: use the screen
	const stopHeight = standalone && ios ? trackAppHeight(document.documentElement) : () => undefined;

	const onPrompt = (e: Event) => {
		// keep the browser's own mini bar away; the settings card offers the install
		e.preventDefault();
		installPrompt = e as InstallPrompt;
	};
	const onInstalled = () => {
		installed = true;
		installPrompt = null;
	};
	window.addEventListener('beforeinstallprompt', onPrompt);
	window.addEventListener('appinstalled', onInstalled);

	const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
	const onController = () => {
		if (reloading) location.reload();
	};
	// a tab left open for days still learns about a new version when it comes back to the front
	const onVisible = () => {
		if (document.visibilityState === 'visible') void registration?.update().catch(() => undefined);
	};
	if (sw) {
		sw.addEventListener('controllerchange', onController);
		// on a first visit SvelteKit registers the worker after the page loads: wait for it
		void sw.ready.then(watch);
		document.addEventListener('visibilitychange', onVisible);
	}
	return () => {
		started = false;
		stopHeight();
		standaloneQuery.removeEventListener('change', readStandalone);
		window.removeEventListener('beforeinstallprompt', onPrompt);
		window.removeEventListener('appinstalled', onInstalled);
		sw?.removeEventListener('controllerchange', onController);
		document.removeEventListener('visibilitychange', onVisible);
	};
}
