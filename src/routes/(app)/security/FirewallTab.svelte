<script lang="ts">
	import FlameIcon from '@lucide/svelte/icons/flame';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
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

	let { firewall, active = $bindable(null) }: { firewall: FirewallView; active: ActiveSecurity } =
		$props();
</script>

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
					<Table.Root aria-label={m.security_rules_table()} data-testid="rules-table">
						<Table.Header>
							<Table.Row>
								<Table.Head>{m.security_col_num()}</Table.Head>
								<Table.Head>{m.security_col_to()}</Table.Head>
								<Table.Head>{m.security_col_action()}</Table.Head>
								<Table.Head class="hidden md:table-cell">{m.security_col_from()}</Table.Head>
								<Table.Head class="hidden md:table-cell">{m.security_col_comment()}</Table.Head>
								<Table.Head class="hidden md:table-cell">{m.security_col_v6()}</Table.Head>
								<Table.Head class="text-right">
									<span class="sr-only">{m.security_col_actions()}</span>
								</Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each firewall.rules as r (r.num)}
								<Table.Row data-testid="rule-row" data-num={r.num}>
									<Table.Cell class="tabular-nums">{r.num}</Table.Cell>
									<Table.Cell class="w-full max-w-0 min-w-0 pr-4 whitespace-normal">
										<div class="flex min-w-0 flex-col">
											<span class="font-mono text-sm break-all">{r.to}</span>
											<span class="text-sm break-all text-muted-foreground md:hidden">
												{r.from}{r.comment ? ` · ${r.comment}` : ''}
											</span>
										</div>
									</Table.Cell>
									<Table.Cell>
										<StatusBadge tone={actionTone(r.action)} text={actionLabel(r.action)} />
									</Table.Cell>
									<Table.Cell class="hidden text-sm break-all md:table-cell">{r.from}</Table.Cell>
									<Table.Cell class="hidden text-sm break-all md:table-cell">
										{r.comment ?? ''}
									</Table.Cell>
									<Table.Cell class="hidden md:table-cell">
										{r.v6 ? m.security_v6_yes() : ''}
									</Table.Cell>
									<Table.Cell class="text-right whitespace-nowrap">
										<DangerIconButton
											label={m.security_rule_delete_label({ to: r.to })}
											onclick={() => (active = { kind: 'deleteRule', rule: r })}
										/>
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				{/if}
			</Card.Content>
		</Card.Root>
	</CardGrid>
{/if}
