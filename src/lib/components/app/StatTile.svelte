<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import type { Tone } from './tone.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		label,
		value,
		hint,
		tone = 'muted',
		action,
		children
	}: {
		label: string;
		value: string;
		hint?: string;
		tone?: Tone;
		/** An icon button beside the value: what is behind it. */
		action?: Snippet;
		/** Below the hint: what can be done about it. */
		children?: Snippet;
	} = $props();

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
		<div class="flex min-w-0 items-center gap-2">
			<div class={['truncate text-2xl font-semibold tabular-nums', toneClass[tone]]}>{value}</div>
			{@render action?.()}
		</div>
		{#if hint}
			<div class="text-xs text-muted-foreground">{hint}</div>
		{/if}
		{@render children?.()}
	</Card.Content>
</Card.Root>
