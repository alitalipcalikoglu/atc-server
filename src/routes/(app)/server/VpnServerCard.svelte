<script lang="ts">
	// WireGuard itself: its settings, on or off, and taking it away.
	import SlidersHorizontalIcon from '@lucide/svelte/icons/sliders-horizontal';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { endpointProblemText, type VpnView } from '#lib/vpn.js';
	import VpnSettingsDialog from './VpnSettingsDialog.svelte';

	let {
		vpn,
		settings
	}: {
		vpn: VpnView;
		settings: NonNullable<VpnView['settings']>;
	} = $props();

	type Active = { kind: 'settings' } | { kind: 'power'; on: boolean } | { kind: 'remove' } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const settingsItems = $derived([
		{
			label: m.vpn_state(),
			value: vpn.active ? m.vpn_state_running() : m.vpn_state_stopped()
		},
		{ label: m.vpn_server_address(), value: settings.address, mono: true },
		{ label: m.vpn_subnet(), value: settings.subnet, mono: true },
		{
			label: m.vpn_endpoint(),
			value: `${settings.endpoint}:${settings.port}`,
			mono: true
		},
		{
			label: m.vpn_dns(),
			value: settings.dns ? (vpn.dnsActive ? m.vpn_dns_on() : m.vpn_dns_waiting()) : m.vpn_dns_off()
		},
		{ label: m.vpn_public_key(), value: settings.publicKey, mono: true }
	]);
</script>

<SectionCard
	title={m.vpn_title()}
	description={m.vpn_desc()}
	layout="rows"
	data-testid="vpn-server"
>
	{#snippet tools()}
		<RefreshButton scope="server" />
		<HeaderIconButton
			label={m.vpn_settings()}
			icon={SlidersHorizontalIcon}
			testid="vpn-settings"
			onclick={() => (active = { kind: 'settings' })}
		/>
	{/snippet}
	<SwitchRow
		label={m.vpn_enabled()}
		description={m.vpn_enabled_desc()}
		checked={settings.enabled}
		onchange={(on: boolean) => (active = { kind: 'power', on })}
	/>
	<KeyValue items={settingsItems} />
	{#if vpn.endpointProblem}
		<Notice tone="warn" title={m.vpn_endpoint_problem_title()}>
			{endpointProblemText[vpn.endpointProblem]()}
		</Notice>
	{/if}
	<SettingRow label={m.vpn_remove_row()} description={m.vpn_remove_row_desc()}>
		{#snippet control()}
			<Button variant="destructive" class="tap" onclick={() => (active = { kind: 'remove' })}>
				{m.vpn_remove()}
			</Button>
		{/snippet}
	</SettingRow>
</SectionCard>

{#if active?.kind === 'settings'}
	<VpnSettingsDialog bind:open={dialogs.settings.open} {vpn} />
{:else if active?.kind === 'power'}
	{@const on = active.on}
	<FormDialog
		bind:open={dialogs.power.open}
		danger={!on}
		title={on ? m.vpn_on_title() : m.vpn_off_title()}
		description={on ? m.vpn_on_desc() : m.vpn_off_desc({ count: vpn.devices.length })}
		action={act('vpnEnabled')}
		fields={{ enabled: String(on) }}
		submitLabel={on ? m.vpn_on_submit() : m.vpn_off_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(data, on ? m.vpn_turned_on() : m.vpn_turned_off())}
	/>
{:else if active?.kind === 'remove'}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.vpn_remove_title()}
		description={m.vpn_remove_desc({ devices: vpn.devices.length, rules: vpn.rules.length })}
		action={act('vpnRemove')}
		submitLabel={m.vpn_remove_submit()}
		onsuccess={(data: Record<string, unknown>) => toastSaved(data, m.vpn_removed())}
	/>
{/if}
