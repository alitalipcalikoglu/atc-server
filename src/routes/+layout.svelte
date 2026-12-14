<script lang="ts">
	import './layout.css';
	import AppHead from '#lib/components/app/AppHead.svelte';
	import { DEFAULT_APP_NAME } from '#lib/brand.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	// Marks the document once the client has taken over; tests wait for it before typing, because a
	// value typed before hydration is overwritten when the component mounts.
	$effect(() => {
		document.documentElement.dataset.hydrated = '';
	});
</script>

<AppHead appName={DEFAULT_APP_NAME} />

{@render children()}
