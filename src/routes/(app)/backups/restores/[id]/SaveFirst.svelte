<script lang="ts">
	// In the windows of a restore that replaces something: whether to save it first.
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { id, help }: { id: string; help: string } = $props();
	let on = $state(true);
</script>

<SwitchField
	{id}
	name="saveFirst"
	values={['1', '0']}
	label={m.restore_save_first()}
	help={on ? help : m.restore_save_first_off()}
	bind:checked={on}
/>
