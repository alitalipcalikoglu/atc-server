<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import Hint from '#lib/components/app/Hint.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatTile from '#lib/components/app/StatTile.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import WarnAlert from '#lib/components/app/WarnAlert.svelte';
	import { issueTitles } from '#lib/backup-labels.js';
	import { formatBytes, formatDuration } from '#lib/format.js';
	import { formatVersion } from '#lib/updates.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import { page } from '$app/state';

	let { data }: PageProps = $props();

	const diskTone = $derived(
		data.disk.usedPercent >= 90 ? 'err' : data.disk.usedPercent >= 80 ? 'warn' : 'ok'
	);
	const loadTone = $derived(data.load1 > data.cores ? 'warn' : 'ok');
</script>

<PageTitle section={m.nav_panel()} />

<PageHeader title={m.nav_panel()} />

{#if !data.install.agentUp}
	<AgentDownAlert path={data.install.agentSocketPath} />
{/if}

<CardGrid cols={3}>
	<StatTile label={m.stat_uptime()} value={formatDuration(data.uptimeSeconds)} />
	<StatTile
		label={m.stat_load()}
		value={data.load1.toFixed(2)}
		hint={m.stat_load_hint({ cores: data.cores })}
		tone={loadTone}
	/>
	<StatTile
		label={m.stat_disk()}
		value={`${data.disk.usedPercent}%`}
		hint={m.stat_disk_hint({
			free: formatBytes(data.disk.free),
			total: formatBytes(data.disk.total)
		})}
		tone={diskTone}
	/>
</CardGrid>

{#if data.securityFindings || data.backupIssues.length > 0 || data.openAlerts > 0 || data.panelUpdate}
	<WarnAlert
		title={data.securityFindings
			? m.home_security_warnings({ count: data.securityFindings })
			: data.backupIssues.length > 0
				? issueTitles[data.backupIssues[0]]()
				: data.openAlerts > 0
					? m.home_alerts_open({ count: data.openAlerts })
					: m.home_update_available({ version: formatVersion(data.panelUpdate?.version ?? '') })}
		testid="home-security"
	>
		{#if data.securityFindings}
			<a
				class="underline underline-offset-4"
				href={resolve(localizeHref('/security') as ResolvablePath)}
			>
				{m.home_security_link()}
			</a>
		{/if}
		{#each data.backupIssues as issue (issue)}
			<div data-testid="home-backup" data-issue={issue}>
				{#if data.securityFindings}{issueTitles[issue]()}.{/if}
				<a
					class="underline underline-offset-4"
					href={resolve(localizeHref('/backups') as ResolvablePath)}
				>
					{m.home_backup_link()}
				</a>
			</div>
		{/each}
		{#if data.openAlerts > 0}
			<div data-testid="home-alerts">
				{#if data.securityFindings || data.backupIssues.length > 0}
					{m.home_alerts_open({ count: data.openAlerts })}.
				{/if}
				<a
					class="underline underline-offset-4"
					href={resolve(localizeHref('/notifications?tab=events') as ResolvablePath)}
				>
					{m.home_alerts_link()}
				</a>
			</div>
		{/if}
		{#if data.panelUpdate}
			<div data-testid="home-update">
				{#if data.securityFindings || data.backupIssues.length > 0 || data.openAlerts > 0}
					{m.home_update_available({ version: formatVersion(data.panelUpdate.version) })}.
				{/if}
				<a
					class="underline underline-offset-4"
					href={resolve(localizeHref('/settings?tab=updates') as ResolvablePath)}
				>
					{m.home_update_link()}
				</a>
			</div>
		{/if}
	</WarnAlert>
{/if}

<CardGrid>
	<Card.Root>
		<ListHeader title={m.install_title()} description={m.install_description()} />
		<Card.Content class="divide-y">
			<SettingRow label={m.install_db()}>
				{#snippet control()}
					<StatusBadge
						tone={data.install.dbMigrated ? 'ok' : 'err'}
						text={data.install.dbMigrated ? m.status_ready() : m.status_error()}
					/>
				{/snippet}
			</SettingRow>
			<SettingRow
				label={m.install_agent()}
				description={m.install_agent_path({ path: data.install.agentSocketPath })}
			>
				{#snippet control()}
					<Hint text={m.hint_agent_socket()} />
					<StatusBadge
						tone={data.install.agentUp ? 'ok' : 'warn'}
						text={data.install.agentUp ? m.server_agent_connected() : m.status_missing()}
					/>
				{/snippet}
			</SettingRow>
		</Card.Content>
	</Card.Root>
	{#if data.selfUsage}
		{@const u = data.selfUsage}
		{@const units = [
			{
				key: 'atc-panel.service',
				label: m.home_footprint_panel(),
				v: u.units['atc-panel.service']
			},
			{
				key: 'atc-agent.service',
				label: m.home_footprint_agent(),
				v: u.units['atc-agent.service']
			},
			{ key: 'caddy.service', label: m.home_footprint_caddy(), v: u.units['caddy.service'] }
		]}
		<Card.Root data-testid="home-footprint">
			<ListHeader
				title={m.home_footprint_title({ name: page.data.appName })}
				description={m.home_footprint_desc()}
			/>
			<Card.Content class="divide-y">
				{#each units as row (row.key)}
					<SettingRow
						label={row.label}
						description={row.v.running
							? m.home_footprint_unit({
									memory: formatBytes(row.v.memoryBytes),
									cpu: row.v.cpuPct.toFixed(1)
								})
							: undefined}
					>
						{#snippet control()}
							<StatusBadge
								tone={row.v.running ? 'ok' : 'warn'}
								text={row.v.running ? m.services_state_active() : m.services_state_inactive()}
							/>
						{/snippet}
					</SettingRow>
				{/each}
				<SettingRow
					label={m.home_footprint_disk()}
					description={m.home_footprint_disk_desc({
						install: formatBytes(u.disk.install),
						data: formatBytes(u.disk.data),
						logs: formatBytes(u.disk.logs)
					})}
				>
					{#snippet control()}
						<span class="text-sm font-medium whitespace-nowrap">
							{formatBytes(u.disk.install + u.disk.data + u.disk.logs)}
						</span>
					{/snippet}
				</SettingRow>
			</Card.Content>
		</Card.Root>
	{/if}
	{#if data.updates}
		{@const updates = data.updates}
		<Card.Root data-testid="home-updates">
			<ListHeader title={m.home_updates_title()} description={m.home_updates_desc()} />
			<Card.Content class="divide-y">
				<SettingRow
					label={updates.count === 0
						? m.home_updates_none()
						: m.home_updates({ count: updates.count, security: updates.security })}
				>
					{#snippet control()}
						<StatusBadge
							tone={updates.count === 0 ? 'ok' : updates.security > 0 ? 'warn' : 'info'}
							text={updates.count === 0
								? m.home_updates_badge_ok()
								: m.home_updates_badge_pending({ count: updates.count })}
						/>
					{/snippet}
				</SettingRow>
				<SettingRow label={m.home_updates_link()}>
					{#snippet control()}
						<Button
							href={resolve(localizeHref('/services?tab=updates') as ResolvablePath)}
							variant="secondary"
							class="tap"
						>
							{m.home_updates_link()}
						</Button>
					{/snippet}
				</SettingRow>
			</Card.Content>
		</Card.Root>
	{/if}
</CardGrid>
