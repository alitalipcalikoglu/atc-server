<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import PasswordInput from '#lib/components/app/PasswordInput.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		label,
		help,
		error,
		name,
		value = $bindable(''),
		shown = $bindable(false),
		required,
		autocomplete,
		type = 'text',
		step,
		min,
		max,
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
		type?: 'text' | 'password' | 'date' | 'datetime-local';
		/** Of a date and time: 1 lets the seconds be chosen too. */
		step?: number;
		min?: string;
		max?: string;
		inputmode?: HTMLInputAttributes['inputmode'];
		maxlength?: number;
		readonly?: boolean;
		autofocus?: boolean;
		/** What an empty field stands for (a default); never the only description of the field. */
		placeholder?: string;
		id: string;
		name: string;
		value?: string;
		/** Of a password: whether what is typed can be read. */
		shown?: boolean;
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
		{#if type === 'password'}
			<PasswordInput
				{id}
				bind:value
				bind:shown
				aria-invalid={error ? true : undefined}
				aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
				{name}
				{required}
				{autocomplete}
				{maxlength}
				{autofocus}
				{placeholder}
				{onkeydown}
			/>
		{:else}
			<Input
				{id}
				bind:value
				aria-invalid={error ? true : undefined}
				aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
				{name}
				{required}
				{autocomplete}
				{type}
				{step}
				{min}
				{max}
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
		{/if}
		{#if action}{@render action()}{/if}
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted id="{id}-help">{help}</Muted>
	{/if}
</div>
