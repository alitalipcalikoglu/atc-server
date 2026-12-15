<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';

	let {
		id,
		label,
		help,
		error,
		name,
		value = $bindable(''),
		required,
		autocomplete,
		type = 'text',
		inputmode,
		maxlength,
		readonly,
		autofocus,
		onkeydown
	}: {
		onkeydown?: (event: KeyboardEvent) => void;
		type?: 'text' | 'password';
		inputmode?: HTMLInputAttributes['inputmode'];
		maxlength?: number;
		readonly?: boolean;
		autofocus?: boolean;
		id: string;
		name: string;
		value?: string;
		required?: boolean;
		autocomplete?: HTMLInputAttributes['autocomplete'];
		label: string;
		help?: string;
		error?: string;
	} = $props();
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<Input
		{id}
		bind:value
		aria-invalid={error ? true : undefined}
		aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
		{name}
		{required}
		{autocomplete}
		{type}
		{inputmode}
		{maxlength}
		{readonly}
		{autofocus}
		{onkeydown}
		class="tap"
	/>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<p id="{id}-help" class="text-sm text-muted-foreground">{help}</p>
	{/if}
</div>
