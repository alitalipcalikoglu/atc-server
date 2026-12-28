<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import { canControl, statusKey, statusTone, type ActiveApp, type AppSummary } from '#lib/apps.js';
	import { formatBytes, formatDuration, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { statusLabels } from '#lib/apps-labels.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { apps, active = $bindable(null) }: { apps: readonly AppSummary[]; active: ActiveApp } =
		$props();

	let query = $state(addressQuery());
</script>

{#snippet appCell(a: AppSummary)}
	{@const key = statusKey(a.process)}
	<RowTitle name={a.name} href={href(`/apps/${a.id}`)}>
		<span data-testid="app-status" data-status={key}>
			<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
		</span>
		{#if a.health}<StatusBadge tone="warn" text={m.apps_health_loose_badge()} />{/if}
		<Muted as="span">
			<span data-testid="app-port">{m.apps_port({ port: a.port })}</span>
			<span class="whitespace-nowrap" data-testid="app-node">
				· {a.phpVersion
					? m.apps_php_version({ version: a.phpVersion })
					: a.nodeVersion
						? m.apps_node_version({ version: a.nodeVersion })
						: m.apps_node_default()}
			</span>
		</Muted>
	</RowTitle>
	{#if a.process && key === 'online'}
		<Muted as="div" data-testid="app-usage">
			{m.apps_usage({
				memory: formatBytes(a.process.memoryBytes),
				cpu: formatPercent(a.process.cpuPct),
				restarts: a.process.restarts,
				uptime: formatDuration((a.process.uptimeMs ?? 0) / 1000)
			})}
		</Muted>
	{/if}
{/snippet}

<SectionCard title={m.apps_list_title()} description={m.apps_list_desc()} layout="stack">
	{#snippet tools()}
		<SearchField
			count={apps.length}
			id="app-filter"
			label={m.apps_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="apps" />
		<AddButton label={m.apps_new()} onclick={() => (active = { kind: 'create' })} />
	{/snippet}

	<RecordTable
		label={m.apps_table_label()}
		testid="apps-table"
		items={apps}
		{query}
		match={(a: AppSummary) => [a.name, a.id, a.port]}
		empty={{ icon: BoxesIcon, title: m.apps_empty_title(), description: m.apps_empty_desc() }}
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
				<RowMenuItem icon={ExternalLinkIcon} label={m.apps_open()} href={href(`/apps/${a.id}`)} />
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
</SectionCard>
