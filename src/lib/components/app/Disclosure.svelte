<script lang="ts">
	// Settings most people never need, behind a button. The closed part stays in the page (hidden
	// until found), so its fields are still sent with the form and the browser's search opens it.
	// No bits-ui Collapsible: it writes inline styles, which the CSP blocks.
	import type { Snippet } from 'svelte';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		label,
		open = $bindable(false),
		testid,
		class: className,
		children
	}: {
		label: string;
		open?: boolean;
		testid?: string;
		class?: string;
		children: Snippet;
	} = $props();

	const id = $props.id();
</script>

<div class={['flex min-w-0 flex-col gap-4', className]} data-testid={testid}>
	<Button
		type="button"
		variant="ghost"
		class="tap -ml-3 w-fit"
		aria-expanded={open}
		aria-controls="{id}-content"
		onclick={() => (open = !open)}
	>
		<ChevronDownIcon
			class={['size-4 transition-transform motion-reduce:transition-none', open && 'rotate-180']}
			aria-hidden="true"
		/>
		{label}
	</Button>
	<div
		id="{id}-content"
		class="flex min-w-0 flex-col gap-6"
		hidden={open ? undefined : 'until-found'}
		onbeforematch={() => (open = true)}
	>
		{@render children()}
	</div>
</div>
