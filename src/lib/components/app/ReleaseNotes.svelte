<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { notesBlocks, notesParts } from '#lib/updates.js';

	// A release's notes: Markdown headings and bullet lists shown as such, everything as text (no
	// HTML from the notes). The update card and the installed releases show them through this box.
	let {
		notes,
		testid,
		tall = false
	}: {
		notes: string;
		testid?: string;
		/** Room for the whole text in a dialog instead of a short preview in a card. */
		tall?: boolean;
	} = $props();

	const blocks = $derived(notesBlocks(notes));
</script>

{#snippet line(text: string)}
	{#each notesParts(text) as part, i (i)}{#if part.code}<code
				class={['font-mono text-xs', part.strong && 'font-semibold']}
			>
				{part.text}
			</code>{:else if part.strong}<strong class="font-semibold">
				{part.text}
			</strong>{:else}{part.text}{/if}{/each}
{/snippet}

<!-- A scrollable region must be reachable by keyboard. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	class={[
		'flex flex-col gap-2 overflow-auto rounded-md border bg-background p-3 text-sm text-foreground',
		tall ? 'max-h-[60vh]' : 'max-h-56'
	]}
	tabindex="0"
	role="region"
	aria-label={m.selfupdate_notes()}
	data-testid={testid}
>
	{#each blocks as b, i (i)}
		{#if b.kind === 'heading'}
			<p class="font-semibold" data-notes-heading>{b.text}</p>
		{:else if b.kind === 'list'}
			<ul class="flex list-disc flex-col gap-1 pl-5">
				{#each b.items as item, j (j)}<li>{@render line(item)}</li>{/each}
			</ul>
		{:else}
			<p>{@render line(b.text)}</p>
		{/if}
	{:else}
		<p class="text-muted-foreground">{m.selfupdate_no_notes()}</p>
	{/each}
</div>
