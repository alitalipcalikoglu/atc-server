<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveDocker, VolumeSummary } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		volumes,
		active = $bindable(null)
	}: { volumes: readonly VolumeSummary[]; active: ActiveDocker } = $props();

	let query = $state(addressQuery());
</script>

{#snippet volumeCell(v: VolumeSummary)}
	<RowTitle name={v.name}>
		<StatusBadge
			tone={v.inUse ? 'ok' : 'muted'}
			text={v.inUse ? m.docker_in_use() : m.docker_unused()}
		/>
	</RowTitle>
	<Muted as="span">{v.driver}</Muted>
{/snippet}

<SectionCard title={m.docker_volumes_title()} description={m.docker_volumes_desc()}>
	{#snippet tools()}
		<SearchField
			count={volumes.length}
			id="volume-filter"
			label={m.docker_volumes_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="docker" />
		<AddButton
			label={m.docker_volume_create()}
			onclick={() => (active = { kind: 'createVolume' })}
		/>
	{/snippet}

	<RecordTable
		label={m.docker_volumes_table()}
		testid="volumes-table"
		items={volumes}
		empty={{
			icon: HardDriveIcon,
			title: m.docker_volumes_empty_title(),
			description: m.docker_volumes_empty_desc()
		}}
		{query}
		match={(v: VolumeSummary) => [v.name, v.driver, v.mountpoint]}
		rowKey={(v: VolumeSummary) => v.name}
		row={(v: VolumeSummary) => ({ 'data-testid': 'volume-row', 'data-name': v.name })}
		columns={[
			{ label: m.docker_col_volume(), main: true, cell: volumeCell },
			{
				label: m.docker_col_mountpoint(),
				hideBelow: 'md',
				mono: true,
				text: (v: VolumeSummary) => v.mountpoint
			}
		]}
	>
		{#snippet actions(v: VolumeSummary)}
			<DangerIconButton
				label={m.docker_volume_remove_label({ name: v.name })}
				disabled={v.inUse}
				reason={m.docker_error_volume_in_use()}
				onclick={() => (active = { kind: 'removeVolume', volume: v })}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>
