<script lang="ts">
	// Who may reach a VPN-only target: every device, or the ones ticked. The fields of the rule
	// dialog on Server › VPN and of the VPN card of a site or an app (same form, same action).
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		devices,
		selected = $bindable([]),
		all = $bindable(true),
		error
	}: {
		devices: readonly { id: string; name: string; address: string }[];
		/** Device ids ticked while not all. */
		selected?: string[];
		all?: boolean;
		error?: string;
	} = $props();

	const options = $derived(
		devices.map((d) => ({
			value: d.id,
			label: m.vpn_device_option({ name: d.name, address: d.address })
		}))
	);
</script>

<input type="hidden" name="devices" value={all ? 'all' : selected.join(',')} />
<div class="flex min-w-0 flex-col gap-2">
	<SwitchField id="vpn-all-devices" label={m.vpn_rule_all_devices()} bind:checked={all} />
	{#if devices.length === 0}
		<Muted>{m.vpn_rule_no_devices()}</Muted>
	{:else}
		<CheckboxList id="vpn-device" {options} bind:selected {all} />
	{/if}
	<FormError message={error} />
</div>
