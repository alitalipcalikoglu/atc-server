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
	import { replaceState } from '$app/navigation';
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
</script>

<AppHead appName={DEFAULT_APP_NAME} />
{#if data.launch}
	<SplashScreen />
{/if}
<UpdateBanner />
<PullToRefresh />

{@render children()}
<!-- here and not in the signed-in layout: signing in and the first setup report with toasts too -->
<Toaster theme={data.theme} />
