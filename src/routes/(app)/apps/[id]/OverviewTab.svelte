<script lang="ts">
	import RuntimeEnvDialog from './RuntimeEnvDialog.svelte';
	import UsageCard from './UsageCard.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import LinkedSitesCard from '#lib/components/app/LinkedSitesCard.svelte';
	import type { LinkedSite } from '#lib/docker.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { act } from '#lib/action-url.js';
	import {
		canControl,
		canReload,
		statusKey,
		statusTone,
		type ActiveApp,
		type AppSummary,
		type ProcessRow
	} from '#lib/apps.js';
	import { statusLabels } from '#lib/apps-labels.js';
	import { formatBytes, formatDuration, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { releaseLabel } from '#lib/sites.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import DiskUsage from '#lib/components/app/DiskUsage.svelte';

	let {
		app,
		processes,
		currentRelease,
		sites,
		writes,
		disk = null,
		active = $bindable(null)
	}: {
		app: AppSummary;
		/** Every pm2 process of the app; more than one when it runs from an ecosystem file. */
		processes: readonly ProcessRow[];
		currentRelease: string | null;
		sites: readonly LinkedSite[];
		/** Folders the running app writes into its release (lost on the next deploy). */
		writes: readonly { path: string; files: number }[];
		/** Use against the app's disk limit, when it has one and quota counts it. */
		disk?: { usedBytes: number; limitBytes: number } | null;
		active: ActiveApp;
	} = $props();

	const key = $derived(statusKey(app.process));
	const p = $derived(app.process ?? null);
	const running = $derived(key === 'online' || key === 'starting');

	let envOpen = $state(false);
	const none = m.apps_value_none;
	const items = $derived([
		{ label: m.apps_kv_pid(), value: p?.pid ? String(p.pid) : none() },
		{
			label: m.apps_kv_uptime(),
			value: p?.uptimeMs ? formatDuration(p.uptimeMs / 1000) : none()
		},
		{ label: m.apps_kv_restarts(), value: p ? String(p.restarts) : none() },
		{ label: m.apps_kv_memory(), value: p ? formatBytes(p.memoryBytes) : none() },
		{ label: m.apps_kv_cpu(), value: p ? formatPercent(p.cpuPct) : none() },
		{ label: m.apps_kv_port(), value: String(app.port), mono: true },
		{ label: m.apps_kv_user(), value: app.user, mono: true },
		{ label: m.apps_kv_dir(), value: app.dir, mono: true },
		{
			label: m.apps_kv_release(),
			value: currentRelease ? releaseLabel(currentRelease) : none(),
			mono: true
		},
		{ label: m.apps_kv_node(), value: p?.interpreter ?? app.nodeVersion ?? none(), mono: true }
	]);
</script>

{#snippet statusCell(proc: ProcessRow)}
	{@const k = statusKey(proc)}
	<StatusBadge tone={statusTone(k)} text={statusLabels[k]()} />
{/snippet}

{#if writes.length}
	<Notice tone="warn" title={m.apps_writes_title()} testid="release-writes">
		<p>{m.apps_writes_desc()}</p>
		<ul class="mt-2 flex flex-col gap-2">
			{#each writes as w (w.path)}
				<li class="flex min-w-0 flex-wrap items-center justify-between gap-2">
					<span class="min-w-0 break-all">
						<code>{w.path}</code> · {m.apps_writes_files({ count: w.files })}
					</span>
					<ConfirmForm
						action={act('persist')}
						fields={{ path: w.path }}
						label={m.apps_writes_persist()}
						title={m.apps_writes_persist_title({ path: w.path })}
						description={m.apps_writes_persist_desc({ path: w.path, name: app.name })}
						confirmLabel={m.apps_writes_persist_submit()}
						done={() => m.apps_writes_persist_done({ path: w.path })}
					/>
				</li>
			{/each}
		</ul>
	</Notice>
{/if}

<CardGrid>
	<SectionCard title={m.apps_process_title()} description={m.apps_process_desc()} layout="stack">
		<div data-testid="process-status" data-status={key}>
			<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
		</div>
		<KeyValue {items} />
		{#if disk}
			{@const pct = disk.limitBytes > 0 ? (disk.usedBytes / disk.limitBytes) * 100 : 0}
			<div class="flex min-w-0 flex-col gap-1.5" data-testid="app-disk">
				<span class="text-sm font-medium">{m.apps_disk_title()}</span>
				<DiskUsage used={disk.usedBytes} total={disk.limitBytes} mount={app.name} />
				{#if pct >= 80}
					<Notice
						tone={pct >= 95 ? 'err' : 'warn'}
						title={m.apps_disk_nearly_full({ percent: Math.round(pct) })}
					/>
				{/if}
			</div>
		{/if}
		{#if canControl(key)}
			<div class="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="secondary"
					class="tap"
					onclick={() => (active = { kind: 'restart', app })}
				>
					{m.apps_restart()}
				</Button>
				{#if canReload(app)}
					<Button
						type="button"
						variant="secondary"
						class="tap"
						onclick={() => (active = { kind: 'reload', app })}
					>
						{m.apps_reload()}
					</Button>
				{/if}
				{#if running}
					<ConfirmForm
						action={act('process')}
						fields={{ id: app.id, action: 'stop' }}
						label={m.apps_stop()}
						title={m.apps_stop_title({ name: app.name })}
						description={m.apps_stop_desc()}
						confirmLabel={m.apps_stop_submit()}
						done={() => m.apps_stop_done({ name: app.name })}
					/>
				{:else}
					<Button
						type="button"
						variant="secondary"
						class="tap"
						onclick={() => (active = { kind: 'start', app })}
					>
						{m.apps_start()}
					</Button>
				{/if}
				<ConfirmForm
					action={act('process')}
					fields={{ id: app.id, action: 'remove' }}
					label={m.apps_remove_process()}
					title={m.apps_remove_process_title({ name: app.name })}
					description={m.apps_remove_process_desc()}
					confirmLabel={m.apps_remove_process_submit()}
					done={() => m.apps_remove_process_done({ name: app.name })}
				/>
				{#if running}
					<Button type="button" variant="secondary" class="tap" onclick={() => (envOpen = true)}>
						{m.apps_runtime_env()}
					</Button>
				{/if}
			</div>
		{:else if key === 'none' && currentRelease}
			<!-- deployed, but pm2 has no process for it (removed, or never started) -->
			<Muted>{m.apps_process_removed()}</Muted>
			<div class="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="secondary"
					class="tap"
					onclick={() => (active = { kind: 'start', app })}
				>
					{m.apps_start()}
				</Button>
			</div>
		{:else}
			<Muted>{m.apps_process_none()}</Muted>
		{/if}
	</SectionCard>
	<LinkedSitesCard
		{sites}
		description={m.apps_sites_desc()}
		empty={{ title: m.apps_sites_empty_title(), description: m.apps_sites_empty_desc() }}
		testid="app-sites"
	/>
</CardGrid>

{#if processes.length > 1}
	<SectionCard title={m.apps_processes_title()} description={m.apps_processes_desc()}>
		<RecordTable
			label={m.apps_processes_title()}
			testid="app-processes"
			items={processes}
			rowKey={(proc: ProcessRow) => proc.name}
			row={(proc: ProcessRow) => ({ 'data-process': proc.name })}
			columns={[
				{
					label: m.apps_col_process(),
					main: true,
					mono: true,
					text: (proc: ProcessRow) => proc.name
				},
				{ label: m.apps_col_status(), cell: statusCell },
				{
					label: m.apps_kv_pid(),
					hideBelow: 'sm',
					text: (proc: ProcessRow) => proc.pid ?? none()
				},
				{
					label: m.apps_kv_memory(),
					right: true,
					text: (proc: ProcessRow) => formatBytes(proc.memoryBytes)
				},
				{
					label: m.apps_kv_cpu(),
					hideBelow: 'sm',
					right: true,
					text: (proc: ProcessRow) => formatPercent(proc.cpuPct)
				},
				{
					label: m.apps_kv_restarts(),
					hideBelow: 'sm',
					right: true,
					text: (proc: ProcessRow) => proc.restarts
				}
			]}
		/>
	</SectionCard>
{/if}

<UsageCard appId={app.id} />

<RuntimeEnvDialog bind:open={envOpen} appId={app.id} appName={app.name} />
