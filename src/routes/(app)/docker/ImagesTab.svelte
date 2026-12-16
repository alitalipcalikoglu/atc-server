<script lang="ts">
	import LayersIcon from '@lucide/svelte/icons/layers';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveDocker, ImageSummary } from '#lib/docker.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let {
		images,
		active = $bindable(null)
	}: { images: readonly ImageSummary[]; active: ActiveDocker } = $props();

	let query = $state('');
	const visible = $derived(images.filter((i) => matchesQuery(query, i.name, i.id)));
</script>

{#snippet imageCell(i: ImageSummary)}
	<RowTitle name={i.dangling ? m.docker_image_untagged() : i.name}>
		<StatusBadge
			tone={i.inUse ? 'ok' : 'muted'}
			text={i.inUse ? m.docker_in_use() : m.docker_unused()}
		/>
	</RowTitle>
	<span class="font-mono text-sm text-muted-foreground">
		{i.id}
		<span class="font-sans sm:hidden">· {formatBytes(i.size)}</span>
	</span>
{/snippet}

<Card.Root>
	<ListHeader title={m.docker_images_title()} description={m.docker_images_desc()}>
		{#if images.length > 0}
			<SearchField id="image-filter" label={m.docker_images_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="docker" />
		<AddButton label={m.docker_pull()} onclick={() => (active = { kind: 'pull' })} />
	</ListHeader>
	<Card.Content>
		{#if images.length === 0}
			<EmptyState
				icon={LayersIcon}
				title={m.docker_images_empty_title()}
				description={m.docker_images_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<RecordTable
				label={m.docker_images_table()}
				testid="images-table"
				items={visible}
				rowKey={(i: ImageSummary) => i.id}
				row={(i: ImageSummary) => ({ 'data-testid': 'image-row', 'data-name': i.name })}
				columns={[
					{ label: m.docker_col_image(), main: true, cell: imageCell },
					{
						label: m.docker_col_size(),
						hideBelow: 'sm',
						text: (i: ImageSummary) => formatBytes(i.size)
					},
					{
						label: m.docker_col_created(),
						hideBelow: 'md',
						text: (i: ImageSummary) => formatDateTime(i.created)
					}
				]}
			>
				{#snippet actions(i: ImageSummary)}
					<DangerIconButton
						label={m.docker_image_remove_label({ name: i.dangling ? i.id : i.name })}
						disabled={i.inUse}
						reason={m.docker_error_image_in_use()}
						onclick={() => (active = { kind: 'removeImage', image: i })}
					/>
				{/snippet}
			</RecordTable>
		{/if}
	</Card.Content>
</Card.Root>
