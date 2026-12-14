<script lang="ts">
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		name,
		label,
		isSet,
		help,
		error,
		required,
		value = $bindable('')
	}: {
		id: string;
		name: string;
		label: string;
		/** A value is stored; it is never sent back, a blank field keeps it. */
		isSet: boolean;
		help?: string;
		error?: string;
		required?: boolean;
		value?: string;
	} = $props();
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
		<Label for={id}>{label}</Label>
		<span class="text-sm text-muted-foreground" data-testid="{id}-state">
			{isSet ? m.secret_set_change() : m.secret_not_set()}
		</span>
	</div>
	<Input
		{id}
		{name}
		type="password"
		autocomplete="new-password"
		required={required && !isSet}
		bind:value
		aria-invalid={error ? true : undefined}
		aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
		class="tap"
	/>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help || isSet}
		<p id="{id}-help" class="text-sm text-muted-foreground">
			{isSet ? m.secret_keep_help() : ''}
			{help ?? ''}
		</p>
	{/if}
</div>
