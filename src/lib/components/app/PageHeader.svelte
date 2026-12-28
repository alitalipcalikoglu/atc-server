<script lang="ts">
	import type { Snippet } from 'svelte';
	import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		back,
		docs,
		title,
		badges,
		meta,
		actions
	}: {
		back?: string;
		/** The link to the page's document, before the title. */
		docs?: Snippet;
		title: string;
		/** Status badges and short facts (port, state) shown right beside the title. */
		badges?: Snippet;
		meta?: Snippet;
		actions?: Snippet;
	} = $props();
</script>

<!-- the title asks for 15rem beside the actions: one icon stays next to it on a phone, where the length
     of the description used to push it to a line of its own; a row of buttons still goes below -->
<header
	class="flex min-w-0 flex-wrap items-start justify-between gap-3 sm:items-center"
	data-testid="page-header"
>
	<div class="flex min-w-0 grow basis-60 items-center gap-2">
		{#if back}
			<Button href={back} variant="ghost" size="icon" aria-label={m.back_label()}>
				<ArrowLeftIcon />
			</Button>
		{/if}
		<div class="min-w-0">
			<div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
				<div class="flex min-w-0 items-center gap-2">
					{@render docs?.()}
					<h1 class="truncate text-2xl font-semibold tracking-tight">{title}</h1>
				</div>
				{#if badges}
					<div class="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground">
						{@render badges()}
					</div>
				{/if}
			</div>
			{#if meta}
				<div
					class="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground"
					data-testid="page-meta"
				>
					{@render meta()}
				</div>
			{/if}
		</div>
	</div>
	{#if actions}
		<div class="flex flex-wrap items-center gap-2">{@render actions()}</div>
	{/if}
</header>
