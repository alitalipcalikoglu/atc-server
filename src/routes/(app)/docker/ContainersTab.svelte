<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import BoxIcon from '@lucide/svelte/icons/box';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import CircleArrowUpIcon from '@lucide/svelte/icons/circle-arrow-up';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SiteLinks from '#lib/components/app/SiteLinks.svelte';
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
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

	let {
		containers,
		active = $bindable(null)
	}: { containers: readonly ContainerSummary[]; active: ActiveDocker } = $props();

	let query = $state(addressQuery());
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
		{#if c.imageUpdate}
			<StatusBadge tone="info" text={m.docker_image_update()} />
		{/if}
	</RowTitle>
	<div class="min-w-0 text-sm wrap-anywhere text-muted-foreground">
		{c.image}
		{#if ports.length > 0}
			<span class="whitespace-nowrap">· {ports.join(', ')}</span>
		{/if}
	</div>
	<SiteLinks sites={c.sites} />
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

<SectionCard title={m.docker_containers_title()} description={m.docker_containers_desc()}>
	{#snippet tools()}
		<SearchField
			count={containers.length}
			id="container-filter"
			label={m.docker_containers_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="docker" />
		<AddButton label={m.docker_create()} onclick={() => (active = { kind: 'create' })} />
	{/snippet}

	<RecordTable
		label={m.docker_containers_table()}
		testid="containers-table"
		items={containers}
		empty={{
			icon: BoxIcon,
			title: m.docker_containers_empty_title(),
			description: m.docker_containers_empty_desc()
		}}
		{query}
		match={(c: ContainerSummary) => [
			c.name,
			c.image,
			c.id,
			c.stack,
			...c.sites.flatMap((s) => s.domains)
		]}
		rowKey={(c: ContainerSummary) => c.id}
		row={(c: ContainerSummary) => ({ 'data-testid': 'container-row', 'data-name': c.name })}
		columns={[
			{ label: m.docker_col_container(), main: true, cell: containerCell },
			{ label: m.docker_col_usage(), hideBelow: 'md', cell: usageCell }
		]}
	>
		{#snippet actions(c: ContainerSummary)}
			{@const target = c.target}
			<RowMenu label={m.docker_row_menu({ name: c.name })}>
				{#if target}
					<RowMenuItem
						icon={GlobeIcon}
						label={m.docker_site_add()}
						onselect={() => (active = { kind: 'addSite', targets: [target] })}
					/>
				{/if}
				{#if c.own}
					<RowMenuItem
						icon={CircleArrowUpIcon}
						label={m.docker_update()}
						onselect={() => (active = { kind: 'update', container: c })}
					/>
				{/if}
				<RowMenuItem
					icon={FileTextIcon}
					label={m.docker_logs_open()}
					onselect={() => (active = { kind: 'logs', container: c })}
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
					{#if c.own && !c.stack}
						<RowMenuItem
							icon={PencilIcon}
							label={m.action_edit()}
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
</SectionCard>
