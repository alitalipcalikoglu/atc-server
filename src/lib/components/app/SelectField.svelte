<script lang="ts">
	import * as Select from '#lib/components/ui/select/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		name,
		label,
		options,
		value = $bindable(''),
		help,
		error,
		placeholder = ''
	}: {
		id: string;
		/** Left out when the choice is only the form's own. */
		name?: string;
		label: string;
		options: readonly { value: string; label: string }[];
		value?: string;
		help?: string;
		error?: string;
		/** Shown while nothing is chosen. */
		placeholder?: string;
	} = $props();

	const current = $derived(options.find((o) => o.value === value)?.label);
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	{#if name}<input type="hidden" {name} {value} />{/if}
	<Select.Root type="single" bind:value={() => value, (v) => (value = v)}>
		<Select.Trigger {id} class="tap w-full" aria-invalid={error ? true : undefined}>
			{#if current}{current}{:else}<span class="text-muted-foreground">{placeholder}</span>{/if}
		</Select.Trigger>
		<Select.Content>
			{#each options as o (o.value)}
				<Select.Item value={o.value} label={o.label} />
			{/each}
		</Select.Content>
	</Select.Root>
	{#if error}
		<p class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted>{help}</Muted>
	{/if}
</div>
