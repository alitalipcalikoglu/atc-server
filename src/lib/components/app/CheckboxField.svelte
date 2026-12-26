<script lang="ts">
	// One choice of a form that is sent with it. A setting that applies at once is a switch.
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		name,
		label,
		help,
		value = '1',
		checked = $bindable(false)
	}: {
		id: string;
		/** Left out where the page reads `checked` itself. */
		name?: string;
		label: string;
		help?: string;
		/** What is sent when it is ticked. */
		value?: string;
		checked?: boolean;
	} = $props();
</script>

<div class={['flex min-h-9 gap-3', help ? 'items-start' : 'items-center']}>
	<Checkbox
		{id}
		{name}
		{value}
		class={help ? 'mt-0.5' : undefined}
		bind:checked
		aria-describedby={help ? `${id}-help` : undefined}
	/>
	<div class="min-w-0">
		<Label for={id}>{label}</Label>
		{#if help}<Muted id="{id}-help">{help}</Muted>{/if}
	</div>
</div>
