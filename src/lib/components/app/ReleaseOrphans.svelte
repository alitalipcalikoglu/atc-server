<script lang="ts">
	// Release folders without a deploy record: what interrupted runs left behind.
	import { sizeLabel } from '#lib/size-label.js';
	import type { RefreshScope } from '#lib/refresh.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { OrphanDir, Release } from '#lib/releases.js';

	let {
		orphans,
		deleting = $bindable(null),
		refreshScope
	}: {
		orphans: readonly OrphanDir[];
		/** The one to delete; the window that asks first is the history's. */
		deleting?: Release | OrphanDir | null;
		refreshScope?: RefreshScope;
	} = $props();

	const verbs = new RowActions();
	const removeAll = () =>
		verbs.run('deleteOrphanDirs', {}, (data) =>
			m.apps_orphans_deleted({ count: Number(data.dirs) })
		);
</script>

<SectionCard
	title={m.apps_orphans_title()}
	description={m.apps_orphans_desc()}
	data-testid="orphan-dirs"
>
	{#snippet tools()}
		<RefreshButton scope={refreshScope} />
		<ConfirmButton
			iconComponent={Trash2Icon}
			label={m.apps_orphans_delete_all()}
			title={m.apps_orphans_delete_all_title()}
			description={m.apps_orphans_delete_all_desc({
				count: orphans.length,
				size: formatBytes(orphans.reduce((a, d) => a + (d.bytes ?? 0), 0))
			})}
			confirmLabel={m.apps_release_delete_confirm()}
			onconfirm={() => removeAll()}
		/>
	{/snippet}

	<RecordTable
		label={m.apps_orphans_title()}
		items={orphans}
		rowKey={(d: OrphanDir) => d.path}
		row={(d: OrphanDir) => ({ 'data-testid': 'orphan-row', 'data-name': d.name })}
		columns={[
			{
				label: m.files_col_name(),
				main: true,
				mono: true,
				wrap: true,
				text: (d: OrphanDir) => d.name
			},
			{
				label: m.files_col_modified(),
				hideBelow: 'sm',
				text: (d: OrphanDir) => formatDateTime(d.mtime)
			},
			{
				label: m.sites_col_size(),
				right: true,
				text: (d: OrphanDir) => sizeLabel(d.bytes, d.partial)
			}
		]}
	>
		{#snippet actions(d: OrphanDir)}
			<DangerIconButton
				label={m.apps_orphan_delete({ name: d.name })}
				onclick={() => (deleting = d)}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>
