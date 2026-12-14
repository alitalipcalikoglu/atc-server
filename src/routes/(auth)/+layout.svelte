<script lang="ts">
	import ServerIcon from '@lucide/svelte/icons/server';
	import LocaleSwitch from '#lib/components/app/LocaleSwitch.svelte';
	import ThemeToggle from '#lib/components/app/ThemeToggle.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<div class="flex min-h-svh flex-col items-center justify-center gap-6 p-4">
	<div class="flex items-center gap-2 text-lg font-semibold" data-testid="brand">
		<ServerIcon class="size-6" aria-hidden="true" />
		<span>{data.appName}</span>
	</div>
	<main class="w-full max-w-md min-w-0">
		{@render children()}
	</main>
	<footer class="flex items-center gap-2">
		<LocaleSwitch />
		<ThemeToggle />
	</footer>
</div>
