<script lang="ts">
	import OctagonXIcon from '@lucide/svelte/icons/octagon-x';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let { message, title = m.alert_error_title() }: { message?: string; title?: string } = $props();
</script>

{#if message}
	<Alert.Root variant="destructive" role="alert">
		<OctagonXIcon />
		<Alert.Title>{title}</Alert.Title>
		<Alert.Description>{message}</Alert.Description>
	</Alert.Root>
{/if}
