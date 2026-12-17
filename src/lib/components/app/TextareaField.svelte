<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		name,
		label,
		help,
		error,
		rows = 2,
		mono = false,
		value = $bindable(''),
		action
	}: {
		id: string;
		name: string;
		label: string;
		help?: string;
		error?: string;
		rows?: number;
		/** Paths, keys and commands. */
		mono?: boolean;
		value?: string;
		/** One icon button beside the field (a picker that appends a line). */
		action?: Snippet;
	} = $props();
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<div class="flex min-w-0 items-start gap-2">
		<Textarea
			{id}
			{name}
			{rows}
			bind:value
			class={['tap min-w-0 flex-1', mono && 'font-mono']}
			aria-invalid={error ? true : undefined}
			aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
		/>
		{#if action}{@render action()}{/if}
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted id="{id}-help">{help}</Muted>
	{/if}
</div>
