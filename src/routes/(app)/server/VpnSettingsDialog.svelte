<script lang="ts">
	// How the VPN runs: asked for the first time (setup), or changed later.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';
	import { act } from '#lib/action-url.js';
	import { VPN_DEFAULT_PORT, VPN_DEFAULT_SUBNET } from '#lib/shared/vpn-net.js';
	import type { VpnView } from '#lib/vpn.js';
	import { untrack } from 'svelte';

	let {
		open = $bindable(false),
		setup = false,
		vpn
	}: {
		open?: boolean;
		/** The first setup: the network of the devices is asked too. */
		setup?: boolean;
		vpn: VpnView;
	} = $props();

	const was = untrack(() => vpn.settings);
	let port = $state(String(was?.port ?? VPN_DEFAULT_PORT));
	let subnet = $state(VPN_DEFAULT_SUBNET);
	let endpoint = $state(was?.endpoint ?? untrack(() => vpn.suggestedEndpoint));
	let dns = $state(was?.dns ?? true);
</script>

<FormDialog
	bind:open
	title={setup ? m.vpn_setup_dialog_title() : m.vpn_settings_title()}
	description={setup ? m.vpn_setup_dialog_desc() : m.vpn_settings_desc()}
	action={act(setup ? 'vpnSetup' : 'vpnSettings')}
	submitLabel={setup ? m.vpn_setup_submit() : m.action_save()}
	onsuccess={(data: Record<string, unknown>) =>
		toastSaved(data, setup ? m.vpn_setup_done() : m.vpn_settings_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<NumberField
			id="vpn-port"
			name="port"
			label={m.vpn_port()}
			help={m.vpn_port_help()}
			min={1}
			max={65535}
			bind:value={port}
			error={errors.port}
			required
		/>
		{#if setup}
			<TextField
				id="vpn-subnet"
				name="subnet"
				label={m.vpn_subnet()}
				help={m.vpn_subnet_help()}
				bind:value={subnet}
				error={errors.subnet}
				required
			/>
		{/if}
		<TextField
			id="vpn-endpoint"
			name="endpoint"
			label={m.vpn_endpoint()}
			help={m.vpn_endpoint_help()}
			bind:value={endpoint}
			error={errors.endpoint}
			required
		/>
		<input type="hidden" name="dns" value={String(dns)} />
		<SwitchField id="vpn-dns" label={m.vpn_dns_switch()} bind:checked={dns} />
		<Muted>{m.vpn_dns_help()}</Muted>
	{/snippet}
</FormDialog>
