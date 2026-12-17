<script lang="ts">
	// Turns the live stream of a log on or off and shows whether it is connected.
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		live = $bindable(),
		connected
	}: { id: string; live: boolean; connected: boolean } = $props();
</script>

<SwitchField {id} label={m.journal_live()} bind:checked={live}>
	{#if live}
		<StatusBadge
			tone={connected ? 'ok' : 'warn'}
			text={connected ? m.journal_live_connected() : m.journal_live_reconnecting()}
		/>
	{/if}
</SwitchField>
