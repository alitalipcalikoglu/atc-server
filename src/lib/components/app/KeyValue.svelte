<script lang="ts">
	let { items }: { items: readonly { label: string; value: string; mono?: boolean }[] } = $props();
</script>

<dl class="divide-y">
	{#each items as item (item.label)}
		<div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
			<dt class="text-sm text-muted-foreground">{item.label}</dt>
			<dd class={['min-w-0 text-sm font-medium break-words', item.mono && 'font-mono']}>
				{item.value}
			</dd>
		</div>
	{/each}
</dl>
