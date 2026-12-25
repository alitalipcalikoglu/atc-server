<script lang="ts">
	// "Access only through the VPN" for one site or app. It saves through Server › VPN's own actions,
	// with the same device fields as the rule dialog there.
	import { toastSaved } from '#lib/saved-toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import VpnAccessFields from '#lib/components/vpn/VpnAccessFields.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { VpnAccessView } from '#lib/vpn.js';

	let { access }: { access: VpnAccessView } = $props();

	let dialog = $state<'devices' | 'off' | null>(null);
	let all = $state(true);
	let selected = $state<string[]>([]);
	const open = (d: 'devices' | 'off'): void => {
		all = (access.rule?.devices ?? null) === null;
		selected = access.rule?.devices ?? [];
		dialog = d;
	};
	const fields = $derived({ kind: access.kind, target: access.target });
	const names = $derived(new Map(access.devices.map((d) => [d.id, d.name])));
	const who = $derived(
		!access.rule
			? ''
			: access.rule.devices === null
				? m.vpn_rule_every_device()
				: access.rule.devices.map((id) => names.get(id) ?? id).join(', ') || m.vpn_rule_nobody()
	);
</script>

<SectionCard
	title={m.vpn_access_title()}
	description={m.vpn_access_desc()}
	layout="rows"
	data-testid="vpn-access"
>
	{#if !access.ready}
		<SettingRow label={m.vpn_access_switch()} description={m.vpn_access_not_ready()}>
			{#snippet control()}
				<Button variant="secondary" class="tap" href={href('/server?tab=vpn')}>
					{m.vpn_access_open_vpn()}
				</Button>
			{/snippet}
		</SettingRow>
	{:else}
		<SwitchRow
			label={m.vpn_access_switch()}
			description={m.vpn_access_switch_desc()}
			checked={access.rule !== null}
			disabled={!access.firewallActive && access.rule === null}
			onchange={(on: boolean) => open(on ? 'devices' : 'off')}
		/>
		{#if access.rule}
			<SettingRow label={m.vpn_col_who()} description={who}>
				{#snippet control()}
					<Button variant="secondary" class="tap" onclick={() => open('devices')}>
						{m.vpn_access_change()}
					</Button>
				{/snippet}
			</SettingRow>
		{/if}
		{#if access.inheritedFrom}
			<Notice title={m.vpn_access_inherited_title()}>
				{m.vpn_access_inherited({ app: access.inheritedFrom })}
			</Notice>
		{/if}
		{#if !access.firewallActive}
			<Notice tone="warn" title={m.vpn_firewall_off_title()}>{m.vpn_firewall_off()}</Notice>
		{:else if access.devices.length === 0}
			<Muted>{m.vpn_rule_no_devices()}</Muted>
		{/if}
	{/if}
</SectionCard>

{#if dialog === 'devices'}
	<FormDialog
		bind:open={() => true, (o) => !o && (dialog = null)}
		title={m.vpn_access_on_title({ name: access.name })}
		description={m.vpn_access_on_desc({ name: access.name })}
		action={routeAction('/server', 'vpnRuleSave')}
		{fields}
		submitLabel={m.action_save()}
		onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.vpn_rule_saved())}
	>
		{#snippet children(errors: Record<string, string>)}
			<VpnAccessFields devices={access.devices} bind:all bind:selected error={errors.devices} />
		{/snippet}
	</FormDialog>
{:else if dialog === 'off'}
	<FormDialog
		bind:open={() => true, (o) => !o && (dialog = null)}
		danger
		title={m.vpn_rule_remove_title()}
		description={m.vpn_rule_remove_desc({ name: access.name })}
		action={routeAction('/server', 'vpnRuleRemove')}
		{fields}
		submitLabel={m.vpn_rule_remove_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toastSaved(d, m.vpn_rule_removed({ name: access.name }))}
	/>
{/if}
