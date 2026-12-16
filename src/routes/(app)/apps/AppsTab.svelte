<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import * as Card from '#lib/components/ui/card/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import { canControl, statusKey, statusTone, type ActiveApp, type AppSummary } from '#lib/apps.js';
	import { formatBytes, formatDuration, formatPercent } from '#lib/format.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { statusLabels } from '#lib/apps-labels.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';

	let { apps, active = $bindable(null) }: { apps: readonly AppSummary[]; active: ActiveApp } =
		$props();

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);

	let query = $state('');
	const visible = $derived(apps.filter((a) => matchesQuery(query, a.name, a.id, a.port)));
</script>

{#snippet appCell(a: AppSummary)}
	{@const key = statusKey(a.process)}
	<RowTitle name={a.name} href={href(`/apps/${a.id}`)}>
		<span data-testid="app-status" data-status={key}>
			<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
		</span>
		<span class="text-sm text-muted-foreground">
			<span data-testid="app-port">{m.apps_port({ port: a.port })}</span>
			<span class="whitespace-nowrap" data-testid="app-node">
				· {a.nodeVersion ? m.apps_node_version({ version: a.nodeVersion }) : m.apps_node_default()}
			</span>
		</span>
	</RowTitle>
	{#if a.process && key === 'online'}
		<div class="text-sm text-muted-foreground" data-testid="app-usage">
			{m.apps_usage({
				memory: formatBytes(a.process.memoryBytes),
				cpu: formatPercent(a.process.cpuPct),
				restarts: a.process.restarts,
				uptime: formatDuration((a.process.uptimeMs ?? 0) / 1000)
			})}
		</div>
	{/if}
{/snippet}

<Card.Root>
	<ListHeader title={m.apps_list_title()} description={m.apps_list_desc()}>
		{#if apps.length > 0}
			<SearchField id="app-filter" label={m.apps_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="apps" />
		<AddButton label={m.apps_new()} onclick={() => (active = { kind: 'create' })} />
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		{#if apps.length === 0}
			<EmptyState icon={BoxesIcon} title={m.apps_empty_title()} description={m.apps_empty_desc()} />
		{:else}
			{#if visible.length === 0}
				<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
			{:else}
				<RecordTable
					label={m.apps_table_label()}
					testid="apps-table"
					items={visible}
					rowKey={(a: AppSummary) => a.id}
					row={(a: AppSummary) => ({
						'data-testid': 'app-row',
						'data-id': a.id,
						'data-name': a.name
					})}
					columns={[{ label: m.apps_col_app(), main: true, cell: appCell }]}
				>
					{#snippet actions(a: AppSummary)}
						{@const key = statusKey(a.process)}
						<RowMenu label={m.apps_row_menu({ name: a.name })}>
							<RowMenuItem
								icon={ExternalLinkIcon}
								label={m.apps_open()}
								href={href(`/apps/${a.id}`)}
							/>
							{#if canControl(key)}
								<RowMenuItem
									icon={RotateCwIcon}
									label={m.apps_restart()}
									onselect={() => (active = { kind: 'restart', app: a })}
								/>
								{#if key === 'online' || key === 'starting'}
									<RowMenuItem
										icon={SquareIcon}
										label={m.apps_stop()}
										onselect={() => (active = { kind: 'stop', app: a })}
									/>
								{:else}
									<RowMenuItem
										icon={PlayIcon}
										label={m.apps_start()}
										onselect={() => (active = { kind: 'start', app: a })}
									/>
								{/if}
							{/if}

							<RowMenuItem
								icon={Trash2Icon}
								label={m.apps_delete()}
								danger
								onselect={() => (active = { kind: 'delete', app: a })}
							/>
						</RowMenu>
					{/snippet}
				</RecordTable>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>
