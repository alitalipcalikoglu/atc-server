<script lang="ts">
	import type { Snippet } from 'svelte';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import * as Alert from '#lib/components/ui/alert/index.js';

	let { title, testid, children }: { title: string; testid?: string; children?: Snippet } =
		$props();
</script>

<Alert.Root
	role="status"
	data-testid={testid}
	class="border-warning/30 bg-warning/15 text-warning *:data-[slot=alert-description]:text-warning/90"
>
	<TriangleAlertIcon />
	<Alert.Title>{title}</Alert.Title>
	{#if children}
		<Alert.Description>{@render children()}</Alert.Description>
	{/if}
</Alert.Root>
