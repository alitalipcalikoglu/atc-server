<script lang="ts">
	// A switch with its label beside it, for toolbars and short forms.
	import type { ComponentProps, Snippet } from 'svelte';
	import { Label } from '#lib/components/ui/label/index.js';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';

	let {
		id,
		checked = $bindable(false),
		children,
		...rest
	}: ComponentProps<typeof SwitchControl> & {
		id: string;
		/** Shown after the label, e.g. the state of a live stream. */
		children?: Snippet;
	} = $props();
</script>

<div class="flex min-h-9 items-center gap-2">
	<SwitchControl {id} {...rest} bind:checked />
	<Label for={id}>{rest.label}</Label>
	{@render children?.()}
</div>
