<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SetupCard from './SetupCard.svelte';
	import BackupPlanDialog from '#lib/components/backup/BackupPlanDialog.svelte';
	import TwoFactorCards from '#lib/components/account/TwoFactorCards.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import ChannelFormDialog from '#lib/components/notify/ChannelFormDialog.svelte';
	import ServiceDialog from '#lib/components/service/ServiceDialog.svelte';
	import SystemUpdatesDialog from '#lib/components/system/SystemUpdatesDialog.svelte';
	import PanelUpdates from '#lib/components/update/PanelUpdates.svelte';
	import { toast } from 'svelte-sonner';
	import { routeAction } from '#lib/action-url.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import StatTile from '#lib/components/app/StatTile.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { issueTitles } from '#lib/backup-labels.js';
	import { formatBytes, formatDuration } from '#lib/format.js';
	import { formatVersion } from '#lib/updates.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { page } from '$app/state';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

	let { data }: PageProps = $props();

	const diskTone = $derived(
		data.disk.usedPercent >= 90 ? 'err' : data.disk.usedPercent >= 80 ? 'warn' : 'ok'
	);
	const loadTone = $derived(data.load1 > data.cores ? 'warn' : 'ok');
	// setup rows fixed here in a dialog, with the same parts as their own pages
	let backupOpen = $state(false);
	let twoFactorOpen = $state(false);
	let channelOpen = $state(false);
	let caddyOpen = $state(false);
	let updatesOpen = $state(false);
	let panelUpdateOpen = $state(false);
	const verbs = new RowActions();
	// a channel added here can be tried at once, from the toast that names it
	function channelSaved(d: Record<string, unknown>): void {
		const name = String(d.name);
		const id = typeof d.id === 'string' ? d.id : null;
		toast.success(m.notif_channel_created({ name }), {
			action: id
				? {
						label: m.notif_channel_test(),
						onClick: () =>
							void verbs.run(routeAction('/notifications', 'channelTest'), { id }, (r) =>
								m.notif_test_sent({ kind: String(r.kind) })
							)
					}
				: undefined
		});
	}
</script>

<PageTitle section={m.nav_panel()} />

<PageHeader title={m.nav_panel()} />

{#if !data.install.agentUp}
	<AgentDownAlert path={data.install.agentSocketPath} />
{/if}

{#if data.securityFindings || data.backupIssues.length > 0 || data.openAlerts > 0 || data.panelUpdate}
	<Notice
		tone="warn"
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
			<a class="underline underline-offset-4" href={href('/security')}>
				{m.home_security_link()}
			</a>
		{/if}
		{#each data.backupIssues as issue (issue)}
			<div data-testid="home-backup" data-issue={issue}>
				{#if data.securityFindings}{issueTitles[issue]()}.{/if}
				<a class="underline underline-offset-4" href={href('/backups')}>
					{m.home_backup_link()}
				</a>
			</div>
		{/each}
		{#if data.openAlerts > 0}
			<div data-testid="home-alerts">
				{#if data.securityFindings || data.backupIssues.length > 0}
					{m.home_alerts_open({ count: data.openAlerts })}.
				{/if}
				<a class="underline underline-offset-4" href={href('/notifications?tab=events')}>
					{m.home_alerts_link()}
				</a>
			</div>
		{/if}
		{#if data.panelUpdate}
			<div data-testid="home-update">
				{#if data.securityFindings || data.backupIssues.length > 0 || data.openAlerts > 0}
					{m.home_update_available({ version: formatVersion(data.panelUpdate.version) })}.
				{/if}
				{#if data.panelUpdates}
					<Button variant="secondary" class="tap mt-2" onclick={() => (panelUpdateOpen = true)}>
						{m.home_update_link()}
					</Button>
				{/if}
			</div>
		{/if}
	</Notice>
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

<CardGrid>
	<SetupCard
		setup={data.setup}
		agentSocketPath={data.install.agentSocketPath}
		dialogs={{
			backup: () => (backupOpen = true),
			twoFactor: () => (twoFactorOpen = true),
			notifications: () => (channelOpen = true),
			...(data.caddy ? { caddy: () => (caddyOpen = true) } : {})
		}}
	>
		{#if data.updates}
			{@const updates = data.updates}
			<div data-testid="home-updates">
				<SettingRow
					label={updates.count === 0
						? m.home_updates_none()
						: m.home_updates({ count: updates.count, security: updates.security })}
					description={m.home_updates_desc()}
				>
					{#snippet control()}
						<StatusBadge
							tone={updates.count === 0 ? 'ok' : updates.security > 0 ? 'warn' : 'info'}
							text={updates.count === 0
								? m.home_updates_badge_ok()
								: m.home_updates_badge_pending({ count: updates.count })}
						/>
						{#if data.updatesView}
							<Button variant="secondary" class="tap" onclick={() => (updatesOpen = true)}>
								{m.home_updates_link()}
							</Button>
						{/if}
					{/snippet}
				</SettingRow>
			</div>
		{/if}
	</SetupCard>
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
		<SectionCard
			title={m.home_footprint_title({ name: page.data.appName })}
			description={m.home_footprint_desc()}
			layout="rows"
			data-testid="home-footprint"
		>
			{#snippet tools()}
				<RefreshButton scope="home" />
			{/snippet}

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
		</SectionCard>
	{/if}
</CardGrid>

<BackupPlanDialog bind:open={backupOpen} plan={data.backupPlan} />
<ViewDialog bind:open={twoFactorOpen} title={m.setup_2fa_dialog_title()} testid="two-factor-dialog">
	<TwoFactorCards security={data.security} />
</ViewDialog>
<ChannelFormDialog bind:open={channelOpen} onsaved={channelSaved} />
{#if data.caddy}
	<ServiceDialog bind:open={caddyOpen} name={data.caddy.name} service={data.caddy.service} />
{/if}
{#if data.updatesView}
	<SystemUpdatesDialog bind:open={updatesOpen} view={data.updatesView} />
{/if}
{#if data.panelUpdates}
	<ViewDialog
		bind:open={panelUpdateOpen}
		title={m.settings_tab_updates()}
		size="lg"
		testid="panel-update-dialog"
	>
		<div class="flex min-w-0 flex-col gap-section">
			<PanelUpdates data={data.panelUpdates} full={false} refreshScope="home" />
		</div>
	</ViewDialog>
{/if}
