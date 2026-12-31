<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import { untrack } from 'svelte';
	import { OnOpen } from '#lib/on-open.svelte.js';
	import type { HomeParts } from '#lib/server/panel/home-parts.js';
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import HostedCard from './HostedCard.svelte';
	import SetupCard from './SetupCard.svelte';
	import BackupPlanDialog from '#lib/components/backup/BackupPlanDialog.svelte';
	import TwoFactorCards from '#lib/components/account/TwoFactorCards.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import ChannelFormDialog from '#lib/components/notify/ChannelFormDialog.svelte';
	import ServiceDialog from '#lib/components/service/ServiceDialog.svelte';
	import SystemUpdatesDialog from '#lib/components/system/SystemUpdatesDialog.svelte';
	import { toast } from '#lib/toast.js';
	import { routeAction } from '#lib/action-url.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import DiskUseDialog from '#lib/components/app/DiskUseDialog.svelte';
	import StatTile from '#lib/components/app/StatTile.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { homeAttention } from '#lib/home-attention.js';
	import { diskTone } from '#lib/components/app/tone.js';
	import { formatBytes, formatDuration } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { page } from '$app/state';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

	let { data }: PageProps = $props();

	const attention = $derived(homeAttention(data));
	const loadTone = $derived(data.load1 > data.cores ? 'warn' : 'ok');
	// setup rows fixed here in a dialog, with the same parts as their own pages
	let diskOpen = $state(false);
	let backupOpen = $state(false);
	let twoFactorOpen = $state(false);
	let channelOpen = $state(false);
	let caddyOpen = $state(false);
	let updatesOpen = $state(false);
	let panelUpdateOpen = $state(false);
	// What only these windows show is asked for when one opens, and again when the page's own
	// data is new while it is open (an action in the window, a change on the server).
	const caddy = new OnOpen<HomeParts['caddy']>('/api/home/caddy');
	const updatesView = new OnOpen<HomeParts['updates']>('/api/home/updates');
	const panelUpdates = new OnOpen<HomeParts['panel']>('/api/home/panel');
	$effect(() => {
		void data;
		const wanted = [
			caddyOpen && caddy,
			updatesOpen && updatesView,
			panelUpdateOpen && panelUpdates
		];
		untrack(() => {
			for (const part of wanted) if (part) void part.load();
		});
	});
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

<PageHeader title={m.nav_panel()}>
	{#snippet meta()}{m.home_desc()}{/snippet}
	{#snippet docs()}<DocsLink doc="home" />{/snippet}
</PageHeader>

{#if page.url.searchParams.has('closed')}
	<Notice tone="info" title={m.access_closed()} testid="access-closed" />
{/if}

{#if !data.install.agentUp}
	<AgentDownAlert path={data.install.agentSocketPath} />
{/if}

{#if attention.length > 0}
	<Notice tone="warn" title={attention[0].text} testid="home-security">
		{#each attention as item, i (item.testid + (item.issue ?? ''))}
			<div data-testid={item.testid} data-issue={item.issue}>
				{#if i > 0}{item.text}.{/if}
				{#if item.link}
					<a class="underline underline-offset-4" href={href(item.link.to)}>{item.link.label}</a>
				{:else if data.panelUpdate}
					<Button variant="secondary" class="tap mt-2" onclick={() => (panelUpdateOpen = true)}>
						{m.home_update_link()}
					</Button>
				{/if}
			</div>
		{/each}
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
		tone={diskTone(data.disk.usedPercent)}
	>
		{#if data.install.agentUp}
			<Button
				variant="link"
				class="tap h-9 w-fit px-0 underline"
				onclick={() => (diskOpen = true)}
				data-testid="disk-use"
			>
				{m.disk_use_open()}
			</Button>
		{/if}
	</StatTile>
</CardGrid>

<CardGrid>
	<!-- the long list of the setup beside the two short cards; without it those two are a row -->
	<div class={data.setup ? 'flex min-w-0 flex-col gap-section' : 'contents'}>
		<HostedCard hosted={data.hosted} />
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
	</div>
	{#if data.setup}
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
						label={updates.count > 0
							? m.home_updates({ count: updates.count, security: updates.security })
							: updates.rebootRequired
								? m.home_updates_reboot()
								: m.home_updates_none()}
						description={updates.rebootRequired
							? m.updates_reboot_description()
							: m.home_updates_desc()}
					>
						{#snippet control()}
							{#if updates.rebootRequired}
								<StatusBadge tone="warn" text={m.updates_reboot_title()} />
							{/if}
							{#if updates.count > 0}
								<StatusBadge
									tone={updates.security > 0 ? 'warn' : 'info'}
									text={m.home_updates_badge_pending({ count: updates.count })}
								/>
							{:else if !updates.rebootRequired}
								<StatusBadge tone="ok" text={m.home_updates_badge_ok()} />
							{/if}
							<Button variant="secondary" class="tap" onclick={() => (updatesOpen = true)}>
								{m.home_updates_link()}
							</Button>
						{/snippet}
					</SettingRow>
				</div>
			{/if}
		</SetupCard>
	{/if}
</CardGrid>

<DiskUseDialog bind:open={diskOpen} />
{#if data.setup}
	<BackupPlanDialog bind:open={backupOpen} plan={data.backupPlan} />
	<ViewDialog
		bind:open={twoFactorOpen}
		title={m.setup_2fa_dialog_title()}
		testid="two-factor-dialog"
	>
		<TwoFactorCards security={data.security} />
	</ViewDialog>
	<ChannelFormDialog bind:open={channelOpen} onsaved={channelSaved} />
{/if}
{#if data.caddy}
	<ServiceDialog
		bind:open={caddyOpen}
		name="caddy.service"
		service={caddy.value?.service ?? null}
		failed={caddy.failed}
	/>
{/if}
{#if data.updates}
	<SystemUpdatesDialog
		bind:open={updatesOpen}
		view={updatesView.value}
		failed={updatesView.failed}
	/>
{/if}
{#if data.panelUpdate}
	<ViewDialog
		bind:open={panelUpdateOpen}
		title={m.settings_tab_updates()}
		size="lg"
		testid="panel-update-dialog"
	>
		<div class="flex min-w-0 flex-col gap-section">
			{#if panelUpdates.value}
				<!-- fetched with the window: a release waits only now and then -->
				{#await import('#lib/components/update/PanelUpdates.svelte')}
					<DialogLoading failed={false} />
				{:then { default: PanelUpdates }}
					<PanelUpdates data={panelUpdates.value} full={false} refreshScope="home" />
				{:catch}
					<DialogLoading failed />
				{/await}
			{:else}
				<DialogLoading failed={panelUpdates.failed} />
			{/if}
		</div>
	</ViewDialog>
{/if}
