<script lang="ts">
	import './layout.css';
	import AppHead from '#lib/components/app/AppHead.svelte';
	import Toaster from '#lib/components/app/Toaster.svelte';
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
</script>

<AppHead appName={DEFAULT_APP_NAME} />

{@render children()}
<!-- here and not in the signed-in layout: signing in and the first setup report with toasts too -->
<Toaster theme={data.theme} />
