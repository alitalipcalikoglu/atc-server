<script lang="ts">
	// What changes between two versions of a text file: changed lines with a little context, the
	// unchanged runs folded. Added and removed lines carry a sign as well as a colour.
	import { diffRows, lineDiff } from '#lib/line-diff.js';
	import * as m from '#lib/paraglide/messages.js';

	let { label, before, after }: { label: string; before: string; after: string } = $props();

	const rows = $derived(diffRows(lineDiff(before, after)));
	const sign = { same: ' ', add: '+', del: '-' } as const;
</script>

<figure class="flex min-w-0 flex-col gap-2" data-testid="diff-view">
	<figcaption class="text-sm font-medium">{label}</figcaption>
	<div class="max-h-[50vh] overflow-auto rounded-md border bg-muted font-mono text-sm">
		{#each rows as row, i (i)}
			{#if row.op === 'gap'}
				<div class="border-y px-3 py-1 text-muted-foreground">
					{m.diff_unchanged({ count: row.count })}
				</div>
			{:else}
				<div
					class={[
						'flex min-w-0 gap-2 px-3 whitespace-pre-wrap',
						row.op === 'add' && 'bg-success/15',
						row.op === 'del' && 'bg-destructive/15'
					]}
					data-op={row.op}
				>
					<span class="shrink-0 text-muted-foreground select-none" aria-hidden="true">
						{sign[row.op]}
					</span>
					<span class="sr-only">
						{row.op === 'add' ? m.diff_added() : row.op === 'del' ? m.diff_removed() : ''}
					</span>
					<span class="min-w-0 wrap-anywhere">{row.text || ' '}</span>
				</div>
			{/if}
		{/each}
	</div>
</figure>
