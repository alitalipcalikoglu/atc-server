<script lang="ts">
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';

	let {
		id,
		name,
		label,
		help,
		error,
		rows = 4,
		mono = false,
		value = $bindable('')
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
	} = $props();
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<Textarea
		{id}
		{name}
		{rows}
		bind:value
		class={['tap', mono && 'font-mono']}
		aria-invalid={error ? true : undefined}
		aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
	/>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<p id="{id}-help" class="text-sm text-muted-foreground">{help}</p>
	{/if}
</div>
