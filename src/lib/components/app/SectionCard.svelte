<script lang="ts">
	// The one card of the panel: a titled group of settings or one record list. Title with its icon
	// and badges on one row, the description under it, and the header tools at the end of the title
	// row in the standard order (search box, refresh, add, then the record's verbs). On phones the
	// tools drop under the description, full width.
	import type { Component, Snippet } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';

	let {
		title,
		description,
		icon: Icon,
		badges,
		tools,
		layout = 'plain',
		contentClass,
		children,
		...rest
	}: {
		title: string;
		description?: string | Snippet;
		icon?: Component<{ class?: string }>;
		badges?: Snippet;
		tools?: Snippet;
		/** stack: blocks with a gap; rows: `SettingRow`s with lines between them. */
		layout?: 'plain' | 'stack' | 'rows';
		/** Only for a content area that neither layout covers. */
		contentClass?: string;
		/** Left out for a card that is only a notice. */
		children?: Snippet;
		class?: string;
		[data: `data-${string}`]: unknown;
	} = $props();

	const layouts = { plain: undefined, stack: 'flex flex-col gap-4', rows: 'divide-y' };
</script>

<Card.Root {...rest}>
	<Card.Header>
		<Card.Title>
			{#if badges || Icon}
				<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					{#if Icon}<Icon class="size-5" />{/if}
					<h2>{title}</h2>
					{@render badges?.()}
				</div>
			{:else}
				<h2>{title}</h2>
			{/if}
		</Card.Title>
		{#if description}
			<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
				{#if typeof description === 'string'}{description}{:else}{@render description()}{/if}
			</Card.Description>
		{/if}
		{#if tools}
			<Card.Action
				class="flex flex-wrap items-center justify-end gap-2 max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-stretch"
			>
				{@render tools()}
			</Card.Action>
		{/if}
	</Card.Header>
	{#if children}
		<Card.Content class={[layouts[layout], contentClass]}>{@render children()}</Card.Content>
	{/if}
</Card.Root>
