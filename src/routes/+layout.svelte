<script lang="ts">
	import './layout.css';
	import AppHead from '#lib/components/app/AppHead.svelte';
	import Toaster from '#lib/components/app/Toaster.svelte';
	import UpdateBanner from '#lib/components/pwa/UpdateBanner.svelte';
	import SplashScreen from '#lib/components/pwa/SplashScreen.svelte';
	import PullToRefresh from '#lib/components/pwa/PullToRefresh.svelte';
	import { pwa, startPwa } from '#lib/pwa.svelte.js';
	import { repairPush } from '#lib/push-client.js';
	import { untrack } from 'svelte';
	import { afterNavigate, beforeNavigate, replaceState } from '$app/navigation';
	import { markFileLink } from '#lib/download-links.js';
	import { leaveFor, trackPageData } from '#lib/nav-abort.js';
	import { page } from '$app/state';
	import { withoutLaunch } from '#lib/pwa-launch.js';
	import { DEFAULT_APP_NAME } from '#lib/brand.js';
	import { setDateTimePrefs } from '#lib/datetime-prefs.svelte.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// Every formatter reads this preference; set it before the first render and follow later loads.
	// The initial value is wanted here; the effect below follows later loads.
	// svelte-ignore state_referenced_locally
	setDateTimePrefs(data.dateTimePrefs);
	$effect.pre(() => setDateTimePrefs(data.dateTimePrefs));

	// Marks the document once the client has taken over; tests wait for it before typing, because a
	// value typed before hydration is overwritten when the component mounts.
	$effect(() => {
		document.documentElement.dataset.hydrated = '';
	});

	$effect(() => untrack(startPwa));
	// the launch mark leaves the address once the first page is up: a refresh shows no launch screen
	$effect(() => {
		if (data.launch)
			untrack(() => void replaceState(withoutLaunch(new URL(page.url.href)), page.state));
	});
	// signed in: a push subscription made with an old key (reinstalled panel) is made again
	$effect(() => {
		if (data.username) untrack(() => void repairPush());
	});
	// open alerts on the installed app's icon (push messages update it while the app is closed)
	$effect(() => pwa.setBadge(data.openAlerts));

	// moving on before a page finished loading gives up its data request (and the server's work)
	if (typeof window !== 'undefined') trackPageData();
	beforeNavigate(({ to, willUnload }) => {
		if (to && !willUnload) leaveFor(to.url.pathname);
	});
	// SvelteKit skips beforeNavigate for a click made while another page is still loading: once
	// the page that won is shown, whatever still loads for the others is given up
	afterNavigate(({ to }) => {
		if (to) leaveFor(to.url.pathname);
	});
</script>

<svelte:document onclickcapture={markFileLink} />
<AppHead appName={DEFAULT_APP_NAME} />
{#if data.launch}
	<SplashScreen />
{/if}
<UpdateBanner />
<PullToRefresh />

{@render children()}
<!-- here and not in the signed-in layout: signing in and the first setup report with toasts too -->
<Toaster theme={data.theme} />
<!-- the first drawing waits for this (app.html) -->
<span id="page-end" hidden></span>
