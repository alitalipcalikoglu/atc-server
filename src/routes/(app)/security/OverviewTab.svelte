<script lang="ts">
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import { Button } from '#lib/components/ui/button/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatTile from '#lib/components/app/StatTile.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		FINDING_META,
		FINDING_PAGES,
		severityTone,
		type Fail2banView,
		type FirewallView,
		type SecurityFindingCode,
		type SshView
	} from '#lib/security.js';
	import {
		findingDescriptions,
		findingPageLabels,
		findingTitles,
		rootLoginLabel,
		severityLabels,
		tabLabels
	} from '#lib/security-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

	let {
		findings,
		firewall,
		ssh,
		fail2ban
	}: {
		findings: readonly SecurityFindingCode[];
		firewall: FirewallView | null;
		ssh: SshView | null;
		fail2ban: Fail2banView | null;
	} = $props();

	const banned = $derived(fail2ban?.jails.reduce((n, j) => n + j.currentlyBanned, 0) ?? 0);
</script>

<SectionCard
	title={m.security_findings_title()}
	description={m.security_findings_desc()}
	layout="rows"
	data-testid="findings"
>
	{#if findings.length === 0}
		<EmptyState
			icon={ShieldCheckIcon}
			title={m.security_findings_none_title()}
			description={m.security_findings_none_desc()}
		/>
	{:else}
		{#each findings as code (code)}
			{@const meta = FINDING_META[code]}
			<div data-testid="finding" data-code={code}>
				<SettingRow label={findingTitles[code]()} description={findingDescriptions[code]()}>
					{#snippet badge()}
						<StatusBadge
							tone={severityTone(meta.severity)}
							text={severityLabels[meta.severity]()}
						/>
					{/snippet}
					{#snippet control()}
						{#if 'tab' in meta}
							<Button href={href(`/security?tab=${meta.tab}`)} variant="outline" class="tap">
								{m.security_finding_go({ tab: tabLabels[meta.tab]() })}
							</Button>
						{:else}
							<Button href={href(FINDING_PAGES[meta.page])} variant="outline" class="tap">
								{m.security_finding_open({ page: findingPageLabels[meta.page]() })}
							</Button>
						{/if}
					{/snippet}
				</SettingRow>
			</div>
		{/each}
	{/if}
</SectionCard>

<CardGrid cols={3}>
	{#if firewall}
		<StatTile
			label={m.security_tab_firewall()}
			value={!firewall.installed
				? m.security_state_missing()
				: firewall.active
					? m.security_state_on()
					: m.security_state_off()}
			hint={firewall.installed
				? m.security_rules_count({ count: firewall.rules.length })
				: undefined}
			tone={firewall.installed && firewall.active ? 'ok' : 'err'}
		/>
	{/if}
	{#if ssh}
		<StatTile
			label={m.security_tab_ssh()}
			value={m.security_ssh_port_value({ port: ssh.ports.join(', ') })}
			hint={m.security_ssh_hint({
				password: ssh.passwordAuthentication ? m.security_state_on() : m.security_state_off(),
				root: rootLoginLabel(ssh.permitRootLogin)
			})}
			tone={ssh.passwordAuthentication || ssh.permitRootLogin === 'yes' ? 'warn' : 'ok'}
		/>
	{/if}
	{#if fail2ban}
		<StatTile
			label={m.security_tab_fail2ban()}
			value={!fail2ban.installed
				? m.security_state_missing()
				: fail2ban.active
					? m.security_state_on()
					: m.security_state_off()}
			hint={fail2ban.installed ? m.security_banned_count({ count: banned }) : undefined}
			tone={fail2ban.installed && fail2ban.active ? 'ok' : 'warn'}
		/>
	{/if}
</CardGrid>
