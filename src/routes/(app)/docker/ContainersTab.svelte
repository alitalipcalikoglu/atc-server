<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import BoxIcon from '@lucide/svelte/icons/box';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import * as Card from '#lib/components/ui/card/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		formatPorts,
		isRunning,
		stateTone,
		type ActiveDocker,
		type ContainerSummary
	} from '#lib/docker.js';
	import { stateLabel } from '#lib/docker-labels.js';
	import { formatBytes, formatPercent } from '#lib/format.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';

	let {
		containers,
		active = $bindable(null)
	}: { containers: readonly ContainerSummary[]; active: ActiveDocker } = $props();

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);

	let query = $state('');
	const visible = $derived(
		containers.filter((c) => matchesQuery(query, c.name, c.image, c.id, c.stack))
	);
</script>

{#snippet containerCell(c: ContainerSummary)}
	{@const ports = formatPorts(c.ports)}
	<RowTitle name={c.name} href={href(`/docker/${c.id}`)}>
		<span data-testid="container-state" data-state={c.state}>
			<StatusBadge tone={stateTone(c.state)} text={stateLabel(c.state)} />
		</span>
		{#if c.managed}
			<StatusBadge tone="info" text={m.docker_managed()} />
		{/if}
		{#if c.stack}
			<StatusBadge tone="muted" text={m.docker_in_stack({ name: c.stack })} />
		{/if}
	</RowTitle>
	<div class="min-w-0 text-sm break-all text-muted-foreground">
		{c.image}
		{#if ports.length > 0}
			<span class="whitespace-nowrap">· {ports.join(', ')}</span>
		{/if}
	</div>
	{#if c.stats}
		<span class="text-sm text-muted-foreground md:hidden">
			{m.docker_usage({
				cpu: formatPercent(c.stats.cpuPct),
				memory: formatBytes(c.stats.memoryBytes)
			})}
		</span>
	{/if}
{/snippet}

{#snippet usageCell(c: ContainerSummary)}
	{#if c.stats}
		{m.docker_usage({
			cpu: formatPercent(c.stats.cpuPct),
			memory: formatBytes(c.stats.memoryBytes)
		})}
	{:else}
		<span class="text-muted-foreground">{m.docker_value_none()}</span>
	{/if}
{/snippet}

<Card.Root>
	<ListHeader title={m.docker_containers_title()} description={m.docker_containers_desc()}>
		{#if containers.length > 0}
			<SearchField
				id="container-filter"
				label={m.docker_containers_filter_label()}
				bind:value={query}
			/>
		{/if}
		<RefreshButton scope="docker" />
		<AddButton label={m.docker_create()} onclick={() => (active = { kind: 'create' })} />
	</ListHeader>
	<Card.Content>
		{#if containers.length === 0}
			<EmptyState
				icon={BoxIcon}
				title={m.docker_containers_empty_title()}
				description={m.docker_containers_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<RecordTable
				label={m.docker_containers_table()}
				testid="containers-table"
				items={visible}
				rowKey={(c: ContainerSummary) => c.id}
				row={(c: ContainerSummary) => ({ 'data-testid': 'container-row', 'data-name': c.name })}
				columns={[
					{ label: m.docker_col_container(), main: true, cell: containerCell },
					{ label: m.docker_col_usage(), hideBelow: 'md', cell: usageCell }
				]}
			>
				{#snippet actions(c: ContainerSummary)}
					<RowMenu label={m.docker_row_menu({ name: c.name })}>
						<RowMenuItem
							icon={FileTextIcon}
							label={m.docker_logs()}
							href={href(`/docker/${c.id}?tab=logs`)}
						/>
						<RowMenuItem
							icon={RotateCwIcon}
							label={m.docker_restart()}
							onselect={() => (active = { kind: 'restart', container: c })}
						/>
						{#if isRunning(c.state)}
							<RowMenuItem
								icon={SquareIcon}
								label={m.docker_stop()}
								onselect={() => (active = { kind: 'stop', container: c })}
							/>
						{:else}
							<RowMenuItem
								icon={PlayIcon}
								label={m.docker_start()}
								onselect={() => (active = { kind: 'start', container: c })}
							/>
						{/if}

						{#if c.managed}
							<RowMenuItem
								icon={DatabaseIcon}
								label={m.docker_manage_in_databases()}
								href={href(c.databaseId ? `/databases/${c.databaseId}` : '/databases')}
							/>
						{:else}
							{#if !c.stack}
								<RowMenuItem
									icon={PencilIcon}
									label={m.docker_edit()}
									href={href(`/docker/${c.id}?edit=1`)}
								/>
							{/if}
							<RowMenuItem
								icon={Trash2Icon}
								label={m.docker_remove()}
								danger
								onselect={() => (active = { kind: 'remove', container: c })}
							/>
						{/if}
					</RowMenu>
				{/snippet}
			</RecordTable>
		{/if}
	</Card.Content>
</Card.Root>
