<script lang="ts">
	import './layout.css';
	import AppHead from '#lib/components/app/AppHead.svelte';
	import { DEFAULT_APP_NAME } from '#lib/brand.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<AppHead appName={DEFAULT_APP_NAME} />

{@render children()}
