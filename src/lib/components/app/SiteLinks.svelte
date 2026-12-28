<script lang="ts">
	// The domains of linked sites; a published one opens in a new tab.
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import type { LinkedSite } from '#lib/docker.js';

	let { sites }: { sites: readonly LinkedSite[] } = $props();
</script>

<div class="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
	{#each sites as s (s.id)}
		{#if s.url}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- a published site, not a panel route -->
			<a
				href={s.url}
				target="_blank"
				rel="noopener noreferrer"
				data-testid="linked-site"
				class="tap inline-flex min-w-0 items-center gap-1.5 text-sm wrap-anywhere hover:underline"
			>
				<GlobeIcon class="size-3.5 shrink-0" />{s.domains.join(', ')}
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{:else}
			<span
				data-testid="linked-site"
				class="inline-flex min-w-0 items-center gap-1.5 text-sm wrap-anywhere text-muted-foreground"
			>
				<GlobeIcon class="size-3.5 shrink-0" />{s.domains.join(', ')}
			</span>
		{/if}
	{/each}
</div>
