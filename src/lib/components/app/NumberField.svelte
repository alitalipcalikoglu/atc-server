<script lang="ts">
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		name,
		label,
		help,
		error,
		suffix,
		min,
		max,
		step = 1,
		value = $bindable(''),
		required
	}: {
		id: string;
		name: string;
		label: string;
		help?: string;
		error?: string;
		/** Unit shown after the number ("sn", "MB"). */
		suffix?: string;
		min: number;
		max: number;
		step?: number;
		value?: string;
		required?: boolean;
	} = $props();
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<div class="flex min-w-0 items-center gap-2">
		<Input
			{id}
			{name}
			type="number"
			inputmode="numeric"
			{min}
			{max}
			{step}
			{required}
			bind:value
			aria-invalid={error ? true : undefined}
			aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
			class="tap [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
		/>
		{#if suffix}
			<span class="shrink-0 text-sm text-muted-foreground">{suffix}</span>
		{/if}
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted id="{id}-help">{help}</Muted>
	{/if}
</div>
