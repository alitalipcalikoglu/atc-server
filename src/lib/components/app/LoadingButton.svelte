<script lang="ts">
	import type { ComponentProps, Snippet } from 'svelte';
	import Loader2Icon from '@lucide/svelte/icons/loader-2';
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		loading = false,
		disabled,
		children,
		...rest
	}: Omit<ComponentProps<typeof Button>, 'children'> & {
		loading?: boolean;
		children?: Snippet;
	} = $props();
</script>

<Button {...rest} disabled={disabled || loading} aria-busy={loading}>
	{#if loading}
		<Loader2Icon class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
	{/if}
	{@render children?.()}
</Button>
