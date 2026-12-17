<script lang="ts">
	// Secondary text: explanations, counts and "nothing here" lines.
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		as = 'p',
		children,
		...rest
	}: Omit<HTMLAttributes<HTMLElement>, 'class'> & {
		as?: 'p' | 'span' | 'div';
		children: Snippet;
		[data: `data-${string}`]: unknown;
	} = $props();
</script>

<svelte:element this={as} {...rest} class="text-sm text-muted-foreground">
	{@render children()}
</svelte:element>
