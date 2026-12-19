<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Muted from '#lib/components/app/Muted.svelte';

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
		placeholder,
		onkeydown,
		onopen,
		action
	}: {
		/** A read-only field filled by a picker: a click, Enter or Space opens it. */
		onopen?: () => void;
		onkeydown?: (event: KeyboardEvent) => void;
		/** One icon button beside the field (a picker that fills it). */
		action?: Snippet;
		type?: 'text' | 'password' | 'date';
		inputmode?: HTMLInputAttributes['inputmode'];
		maxlength?: number;
		readonly?: boolean;
		autofocus?: boolean;
		/** What an empty field stands for (a default); never the only description of the field. */
		placeholder?: string;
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
	<div class="flex min-w-0 gap-2">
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
			{placeholder}
			aria-haspopup={onopen ? 'dialog' : undefined}
			onclick={onopen}
			onkeydown={(e: KeyboardEvent) => {
				onkeydown?.(e);
				if (!onopen || (e.key !== 'Enter' && e.key !== ' ')) return;
				e.preventDefault();
				onopen();
			}}
			class={['tap min-w-0 flex-1', readonly && 'bg-muted/50', onopen && 'cursor-pointer']}
		/>
		{#if action}{@render action()}{/if}
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted id="{id}-help">{help}</Muted>
	{/if}
</div>
