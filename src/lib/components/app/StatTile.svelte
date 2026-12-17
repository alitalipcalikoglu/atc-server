<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import type { Tone } from './tone.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		label,
		value,
		hint,
		tone = 'muted'
	}: { label: string; value: string; hint?: string; tone?: Tone } = $props();

	const toneClass: Record<Tone, string> = {
		ok: 'text-success',
		warn: 'text-warning',
		err: 'text-destructive',
		info: 'text-info',
		muted: 'text-foreground'
	};
</script>

<Card.Root size="sm" class="min-w-0">
	<Card.Content class="flex min-w-0 flex-col gap-1">
		<Muted as="div">{label}</Muted>
		<div class={['truncate text-2xl font-semibold tabular-nums', toneClass[tone]]}>{value}</div>
		{#if hint}
			<div class="text-xs text-muted-foreground">{hint}</div>
		{/if}
	</Card.Content>
</Card.Root>
