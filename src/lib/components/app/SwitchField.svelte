<script lang="ts">
	// A switch with its label beside it, for toolbars and short forms.
	import type { ComponentProps, Snippet } from 'svelte';
	import { Label } from '#lib/components/ui/label/index.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';

	let {
		id,
		checked = $bindable(false),
		help,
		children,
		...rest
	}: ComponentProps<typeof SwitchControl> & {
		id: string;
		help?: string;
		/** Shown after the label, e.g. the state of a live stream. */
		children?: Snippet;
	} = $props();
</script>

<div class="flex min-w-0 flex-col gap-1">
	<div class="flex min-h-9 items-center gap-2">
		<SwitchControl {id} {...rest} bind:checked />
		<Label for={id}>{rest.label}</Label>
		{@render children?.()}
	</div>
	{#if help}<Muted>{help}</Muted>{/if}
</div>
