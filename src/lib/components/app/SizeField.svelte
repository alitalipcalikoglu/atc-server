<script lang="ts">
	// A size typed as a number with its unit picked beside it (MB / GB); posts `name` and
	// `<name>Unit`. Empty means "no value" (no limit).
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		name,
		label,
		help,
		error,
		warning,
		value = $bindable(''),
		unit = $bindable('GB')
	}: {
		id: string;
		name: string;
		label: string;
		help?: string;
		error?: string;
		/** Shown in place of the help while the value is allowed but probably unwanted. */
		warning?: string;
		value?: string;
		unit?: 'MB' | 'GB';
	} = $props();

	const units = ['MB', 'GB'] as const;
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<div class="flex min-w-0 items-center gap-2">
		<Input
			{id}
			{name}
			type="number"
			inputmode="numeric"
			min={1}
			max={unit === 'GB' ? 65536 : 67108864}
			step={1}
			bind:value
			aria-invalid={error ? true : undefined}
			aria-describedby={error
				? `${id}-error`
				: warning
					? `${id}-warning`
					: help
						? `${id}-help`
						: undefined}
			class="tap min-w-0 flex-1 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
		/>
		<input type="hidden" name="{name}Unit" value={unit} />
		<Select.Root type="single" bind:value={() => unit, (v) => (unit = v === 'MB' ? 'MB' : 'GB')}>
			<Select.Trigger class="tap w-24 shrink-0" aria-label={m.size_unit()}>{unit}</Select.Trigger>
			<Select.Content>
				{#each units as u (u)}
					<Select.Item value={u} label={u} />
				{/each}
			</Select.Content>
		</Select.Root>
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if warning}
		<p id="{id}-warning" class="text-sm text-warning" data-testid="{id}-warning">{warning}</p>
	{:else if help}
		<Muted id="{id}-help">{help}</Muted>
	{/if}
</div>
