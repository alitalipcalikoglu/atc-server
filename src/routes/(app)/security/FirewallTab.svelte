<script lang="ts">
	import FlameIcon from '@lucide/svelte/icons/flame';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import WarnAlert from '#lib/components/app/WarnAlert.svelte';
	import type { ActiveSecurity, FirewallView } from '#lib/security.js';
	import { actionLabel, actionTone } from '#lib/security-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let { firewall, active = $bindable(null) }: { firewall: FirewallView; active: ActiveSecurity } =
		$props();

	type Rule = FirewallView['rules'][number];
</script>

{#snippet toCell(r: Rule)}
	<span class="font-mono text-sm break-all">{r.to}</span>
	<span class="text-sm break-all text-muted-foreground md:hidden">
		{r.from}{r.comment ? ` · ${r.comment}` : ''}
	</span>
{/snippet}

{#snippet actionCell(r: Rule)}
	<StatusBadge tone={actionTone(r.action)} text={actionLabel(r.action)} />
{/snippet}

{#if !firewall.installed}
	<Card.Root data-testid="ufw-missing">
		<Card.Header>
			<Card.Title>
				<h2 class="flex items-center gap-2">
					<FlameIcon class="size-5" aria-hidden="true" />
					{m.security_ufw_missing_title()}
				</h2>
			</Card.Title>
			<Card.Description>{m.security_ufw_missing_desc()}</Card.Description>
		</Card.Header>
	</Card.Root>
{:else}
	{#if firewall.active && !firewall.sshOpen}
		<WarnAlert title={m.security_ssh_closed_title()} testid="ssh-closed">
			{m.security_ssh_closed_desc({ port: firewall.sshPort })}
		</WarnAlert>
	{/if}

	<CardGrid>
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.security_firewall_title()}</h2></Card.Title>
				<Card.Description>{m.security_firewall_desc()}</Card.Description>
			</Card.Header>
			<Card.Content>
				<SettingRow
					label={m.security_firewall_switch()}
					description={m.security_firewall_switch_desc({ port: firewall.sshPort })}
				>
					{#snippet badge()}
						<StatusBadge
							tone={firewall.active ? 'ok' : 'err'}
							text={firewall.active ? m.security_state_on() : m.security_state_off()}
						/>
					{/snippet}
					{#snippet control()}
						<Switch
							bind:checked={
								() => firewall.active, (v) => (active = { kind: 'firewall', enable: v })
							}
							aria-label={m.security_firewall_switch()}
						/>
					{/snippet}
				</SettingRow>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<ListHeader title={m.security_rules_title()} description={m.security_rules_desc()}>
				<RefreshButton scope="security" />
				<AddButton label={m.security_rule_add()} onclick={() => (active = { kind: 'addRule' })} />
			</ListHeader>
			<Card.Content>
				{#if firewall.rules.length === 0}
					<EmptyState
						icon={FlameIcon}
						title={m.security_rules_empty_title()}
						description={firewall.active
							? m.security_rules_empty_desc()
							: m.security_rules_inactive_desc()}
					/>
				{:else}
					<RecordTable
						label={m.security_rules_table()}
						testid="rules-table"
						items={firewall.rules}
						rowKey={(r: Rule) => r.num}
						row={(r: Rule) => ({ 'data-testid': 'rule-row', 'data-num': r.num })}
						columns={[
							{ label: m.security_col_num(), text: (r: Rule) => r.num },
							{ label: m.security_col_to(), main: true, wrap: true, cell: toCell },
							{ label: m.security_col_action(), cell: actionCell },
							{
								label: m.security_col_from(),
								hideBelow: 'md',
								text: (r: Rule) => r.from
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
								label={m.security_rule_delete_label({ to: r.to })}
								onclick={() => (active = { kind: 'deleteRule', rule: r })}
							/>
						{/snippet}
					</RecordTable>
				{/if}
			</Card.Content>
		</Card.Root>
	</CardGrid>
{/if}
