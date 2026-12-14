<script lang="ts">
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let { path }: { path: string } = $props();
</script>

<Alert.Root
	role="status"
	data-testid="agent-down"
	class="border-warning/30 bg-warning/15 text-warning *:data-[slot=alert-description]:text-warning/90"
>
	<TriangleAlertIcon />
	<Alert.Title>{m.server_agent_down_title()}</Alert.Title>
	<Alert.Description>{m.server_agent_down_description({ path })}</Alert.Description>
</Alert.Root>
