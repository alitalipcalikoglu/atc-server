<script lang="ts">
	import FlameIcon from '@lucide/svelte/icons/flame';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import type { ActiveSecurity, FirewallView } from '#lib/security.js';
	import { actionLabel, actionTone, placeLabel } from '#lib/security-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import UndoNotice from './UndoNotice.svelte';

	let { firewall, active = $bindable(null) }: { firewall: FirewallView; active: ActiveSecurity } =
		$props();

	type Rule = FirewallView['rules'][number];
</script>

{#snippet toCell(r: Rule)}
	<span class="font-mono text-sm wrap-anywhere">{placeLabel(r.to)}</span>
	<span class="text-sm wrap-anywhere text-muted-foreground md:hidden">
		{placeLabel(r.from)}{r.comment ? ` · ${r.comment}` : ''}
	</span>
{/snippet}

{#snippet actionCell(r: Rule)}
	<StatusBadge tone={actionTone(r.action)} text={actionLabel(r.action)} />
{/snippet}

{#if !firewall.installed}
	<SectionCard
		title={m.security_firewall_missing_title({ tool: firewall.tool })}
		icon={FlameIcon}
		description={m.security_firewall_missing_desc({ tool: firewall.tool })}
		data-testid="firewall-missing"
	></SectionCard>
{:else}
	<UndoNotice area="firewall" undo={firewall.undo} undone={firewall.undone} />
	{#if firewall.sshPorts.length === 0}
		<Notice tone="warn" title={m.security_ssh_unknown_title()} testid="ssh-unknown">
			<p>{m.security_ssh_unknown_desc()}</p>
			<CommandBlock command="sudo sshd -T" label={m.security_ssh_unknown_command()} />
		</Notice>
	{:else if firewall.active && firewall.ssh === 'closed'}
		<Notice tone="warn" title={m.security_ssh_closed_title()} testid="ssh-closed">
			{m.security_ssh_closed_desc({ port: firewall.sshPorts.join(', ') })}
		</Notice>
	{/if}

	{#if firewall.active && firewall.dockerUnread}
		<Notice tone="warn" title={m.security_finding_docker_unread()} testid="docker-unread">
			<p>{m.security_finding_docker_unread_desc()}</p>
		</Notice>
	{/if}

	{#if firewall.active && firewall.dockerOpen.length > 0}
		<Notice tone="warn" title={m.security_finding_docker_ports()} testid="docker-open">
			<p>{m.security_docker_open_desc()}</p>
			<ul>
				{#each firewall.dockerOpen as c (c.name)}
					<li><code>{c.name}</code> · {c.ports.join(', ')}</li>
				{/each}
			</ul>
		</Notice>
	{/if}

	<CardGrid>
		<SectionCard title={m.security_firewall_title()} description={m.security_firewall_desc()}>
			<SwitchRow
				label={m.security_firewall_switch()}
				description={firewall.sshPorts.length > 0
					? m.security_firewall_switch_desc({ port: firewall.sshPorts.join(', ') })
					: m.security_firewall_switch_desc_plain()}
				checked={firewall.active}
				onchange={(on: boolean) => (active = { kind: 'firewall', enable: on })}
			>
				{#snippet badge()}
					<StatusBadge
						tone={firewall.active ? 'ok' : 'err'}
						text={firewall.active ? m.security_state_on() : m.security_state_off()}
					/>
				{/snippet}
			</SwitchRow>
		</SectionCard>

		<SectionCard title={m.security_rules_title()} description={m.security_rules_desc()}>
			{#snippet tools()}
				<RefreshButton scope="security" />
				<AddButton label={m.security_rule_add()} onclick={() => (active = { kind: 'addRule' })} />
			{/snippet}

			<RecordTable
				label={m.security_rules_table()}
				testid="rules-table"
				items={firewall.rules}
				empty={{
					icon: FlameIcon,
					title: m.security_rules_empty_title(),
					description: firewall.active
						? m.security_rules_empty_desc()
						: m.security_rules_inactive_desc()
				}}
				rowKey={(r: Rule) => r.num}
				row={(r: Rule) => ({ 'data-testid': 'rule-row', 'data-num': r.num })}
				columns={[
					{ label: m.security_col_num(), text: (r: Rule) => r.num },
					{ label: m.security_col_to(), main: true, wrap: true, cell: toCell },
					{ label: m.security_col_action(), cell: actionCell },
					{
						label: m.security_col_from(),
						hideBelow: 'md',
						text: (r: Rule) => placeLabel(r.from)
					},
					{
						label: m.security_col_comment(),
						hideBelow: 'md',
						text: (r: Rule) => r.comment ?? ''
					},
					{
						label: m.security_col_v6(),
						hideBelow: 'md',
						text: (r: Rule) => (r.v6 ? m.security_v6_yes() : '')
					}
				]}
			>
				{#snippet actions(r: Rule)}
					<DangerIconButton
						label={m.security_rule_delete_label({ to: placeLabel(r.to) })}
						onclick={() => (active = { kind: 'deleteRule', rule: r })}
					/>
				{/snippet}
			</RecordTable>
		</SectionCard>
	</CardGrid>
{/if}
