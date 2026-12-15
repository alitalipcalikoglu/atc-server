<script lang="ts">
	import LayersIcon from '@lucide/svelte/icons/layers';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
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

	let {
		images,
		active = $bindable(null)
	}: { images: readonly ImageSummary[]; active: ActiveDocker } = $props();

	let query = $state('');
	const visible = $derived(images.filter((i) => matchesQuery(query, i.name, i.id)));
</script>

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
			<Table.Root aria-label={m.docker_images_table()} data-testid="images-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.docker_col_image()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.docker_col_size()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.docker_col_created()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as i (i.id)}
						<Table.Row data-testid="image-row" data-name={i.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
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
								</div>
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap sm:table-cell">
								{formatBytes(i.size)}
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap md:table-cell">
								{formatDateTime(i.created)}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<DangerIconButton
									label={m.docker_image_remove_label({ name: i.dangling ? i.id : i.name })}
									disabled={i.inUse}
									reason={m.docker_error_image_in_use()}
									onclick={() => (active = { kind: 'removeImage', image: i })}
								/>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
