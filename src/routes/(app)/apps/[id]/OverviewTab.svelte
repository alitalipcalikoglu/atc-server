<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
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
	import type { ActionOutcome } from '#lib/services.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import { releaseLabel } from '#lib/sites.js';

	type Site = { id: string; name: string; domains: string[]; enabled: boolean };

	let {
		app,
		processes,
		currentRelease,
		sites,
		active = $bindable(null)
	}: {
		app: AppSummary;
		/** Every pm2 process of the app; more than one when it runs from an ecosystem file. */
		processes: readonly ProcessRow[];
		currentRelease: string | null;
		sites: readonly Site[];
		active: ActiveApp;
	} = $props();

	const key = $derived(statusKey(app.process));
	const p = $derived(app.process ?? null);
	const running = $derived(key === 'online' || key === 'starting');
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
	const act = (name: string): string => actionUrl(page.url.search, name);
	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);
</script>

<CardGrid>
	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.apps_process_title()}</h2></Card.Title>
			<Card.Description>{m.apps_process_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			<div data-testid="process-status" data-status={key}>
				<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
			</div>
			<KeyValue {items} />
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
							onresult={(r: ActionOutcome) => {
								if (r.type === 'success' && r.data?.ok)
									toast.success(m.apps_stop_done({ name: app.name }));
								else if (r.type === 'success' && typeof r.data?.error === 'string')
									toast.error(r.data.error);
							}}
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
				</div>
			{:else}
				<p class="text-sm text-muted-foreground">{m.apps_process_none()}</p>
			{/if}
		</Card.Content>
	</Card.Root>
	<Card.Root>
		<ListHeader title={m.apps_sites_title()} description={m.apps_sites_desc()}>
			<HeaderIconButton label={m.apps_sites_open()} icon={GlobeIcon} href={href('/sites')} />
		</ListHeader>
		<Card.Content class="flex flex-col gap-4">
			{#if sites.length === 0}
				<EmptyState title={m.apps_sites_empty_title()} description={m.apps_sites_empty_desc()} />
			{:else}
				<Table.Root aria-label={m.apps_sites_table()} data-testid="app-sites">
					<Table.Header>
						<Table.Row>
							<Table.Head>{m.sites_col_site()}</Table.Head>
							<Table.Head>{m.sites_field_domains()}</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each sites as s (s.id)}
							<Table.Row>
								<Table.Cell class="font-medium break-all">
									{s.name}
									{#if !s.enabled}
										<StatusBadge tone="muted" text={m.sites_disabled()} />
									{/if}
								</Table.Cell>
								<Table.Cell class="text-sm break-all">{s.domains.join(', ')}</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		</Card.Content>
	</Card.Root>
</CardGrid>

{#if processes.length > 1}
	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.apps_processes_title()}</h2></Card.Title>
			<Card.Description>{m.apps_processes_desc()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<Table.Root aria-label={m.apps_processes_title()} data-testid="app-processes">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.apps_col_process()}</Table.Head>
						<Table.Head>{m.apps_col_status()}</Table.Head>
						<Table.Head class="max-sm:hidden">{m.apps_kv_pid()}</Table.Head>
						<Table.Head class="text-right">{m.apps_kv_memory()}</Table.Head>
						<Table.Head class="text-right max-sm:hidden">{m.apps_kv_cpu()}</Table.Head>
						<Table.Head class="text-right max-sm:hidden">{m.apps_kv_restarts()}</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each processes as proc (proc.name)}
						{@const k = statusKey(proc)}
						<Table.Row data-process={proc.name}>
							<Table.Cell class="font-mono text-sm break-all">{proc.name}</Table.Cell>
							<Table.Cell><StatusBadge tone={statusTone(k)} text={statusLabels[k]()} /></Table.Cell>
							<Table.Cell class="text-sm tabular-nums max-sm:hidden">
								{proc.pid ?? none()}
							</Table.Cell>
							<Table.Cell class="text-right text-sm tabular-nums">
								{formatBytes(proc.memoryBytes)}
							</Table.Cell>
							<Table.Cell class="text-right text-sm tabular-nums max-sm:hidden">
								{formatPercent(proc.cpuPct)}
							</Table.Cell>
							<Table.Cell class="text-right text-sm tabular-nums max-sm:hidden">
								{proc.restarts}
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</Card.Content>
	</Card.Root>
{/if}
