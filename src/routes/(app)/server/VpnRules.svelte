<script lang="ts">
	// What only VPN devices may reach.
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { type VpnRuleView, type VpnView, vpnRuleName } from '#lib/vpn.js';
	import VpnRuleDialog from './VpnRuleDialog.svelte';

	let {
		vpn
	}: {
		vpn: VpnView;
	} = $props();

	type Active =
		{ kind: 'rule'; rule: VpnRuleView | null } | { kind: 'removeRule'; rule: VpnRuleView } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const deviceNames = $derived(new Map(vpn.devices.map((d) => [d.id, d.name])));
	const whoText = (r: VpnRuleView): string =>
		r.devices === null
			? m.vpn_rule_every_device()
			: r.devices.map((id) => deviceNames.get(id) ?? id).join(', ') || m.vpn_rule_nobody();
</script>

{#snippet ruleCell(r: VpnRuleView)}
	<span class="font-medium break-words">{vpnRuleName(r)}</span>
{/snippet}

<SectionCard title={m.vpn_rules_title()} description={m.vpn_rules_desc()}>
	{#snippet tools()}
		<RefreshButton scope="server" />
		<AddButton
			label={m.vpn_rule_add()}
			testid="vpn-rule-add"
			disabled={!vpn.firewallActive}
			onclick={() => (active = { kind: 'rule', rule: null })}
		/>
	{/snippet}
	{#if !vpn.firewallActive}
		<Notice tone="warn" title={m.vpn_firewall_off_title()}>{m.vpn_firewall_off()}</Notice>
	{/if}
	{#if vpn.guards.unguarded.length}
		<Notice tone="warn" title={m.vpn_unguarded_title()} testid="vpn-unguarded">
			{m.vpn_unguarded({ ports: vpn.guards.unguarded.join(', ') })}
		</Notice>
	{/if}
	{#if vpn.guards.shut.length}
		<Notice tone="warn" title={m.vpn_shut_title()} testid="vpn-shut">
			{m.vpn_shut({ ports: vpn.guards.shut.join(', ') })}
		</Notice>
	{/if}
	{#if !vpn.guards.known}
		<Notice tone="warn" title={m.vpn_guards_unread_title()} testid="vpn-guards-unread">
			{m.vpn_guards_unread()}
		</Notice>
	{/if}
	<RecordTable
		label={m.vpn_rules_title()}
		testid="vpn-rules"
		items={vpn.rules}
		empty={{
			icon: ShieldCheckIcon,
			title: m.vpn_rules_empty_title(),
			description: m.vpn_rules_empty_desc()
		}}
		rowKey={(r: VpnRuleView) => r.id}
		row={(r: VpnRuleView) => ({ 'data-testid': 'vpn-rule-row', 'data-kind': r.kind })}
		columns={[
			{ label: m.vpn_col_target(), main: true, wrap: true, cell: ruleCell },
			{ label: m.vpn_col_who(), text: whoText }
		]}
	>
		{#snippet actions(r: VpnRuleView)}
			<RowMenu label={m.vpn_rule_menu({ name: vpnRuleName(r) })}>
				<RowMenuItem
					icon={PencilIcon}
					label={m.action_edit()}
					onselect={() => (active = { kind: 'rule', rule: r })}
				/>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.vpn_rule_remove()}
					danger
					onselect={() => (active = { kind: 'removeRule', rule: r })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#if active?.kind === 'rule'}
	<VpnRuleDialog bind:open={dialogs.rule.open} rule={active.rule} {vpn} />
{:else if active?.kind === 'removeRule'}
	{@const r = active.rule}
	<FormDialog
		bind:open={dialogs.removeRule.open}
		danger
		title={m.vpn_rule_remove_title()}
		description={m.vpn_rule_remove_desc({ name: vpnRuleName(r) })}
		action={act('vpnRuleRemove')}
		fields={{ kind: r.kind, target: r.target }}
		submitLabel={m.vpn_rule_remove_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(data, m.vpn_rule_removed({ name: vpnRuleName(r) }))}
	/>
{/if}
