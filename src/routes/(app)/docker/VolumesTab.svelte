<script lang="ts">
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveDocker, VolumeSummary } from '#lib/docker.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';

	let {
		volumes,
		active = $bindable(null)
	}: { volumes: readonly VolumeSummary[]; active: ActiveDocker } = $props();

	let query = $state('');
	const visible = $derived(
		volumes.filter((v) => matchesQuery(query, v.name, v.driver, v.mountpoint))
	);
</script>

<Card.Root>
	<ListHeader title={m.docker_volumes_title()} description={m.docker_volumes_desc()}>
		{#if volumes.length > 0}
			<SearchField id="volume-filter" label={m.docker_volumes_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="docker" />
		<AddButton
			label={m.docker_volume_create()}
			onclick={() => (active = { kind: 'createVolume' })}
		/>
	</ListHeader>
	<Card.Content>
		{#if volumes.length === 0}
			<EmptyState
				icon={HardDriveIcon}
				title={m.docker_volumes_empty_title()}
				description={m.docker_volumes_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<Table.Root aria-label={m.docker_volumes_table()} data-testid="volumes-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.docker_col_volume()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.docker_col_mountpoint()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as v (v.name)}
						<Table.Row data-testid="volume-row" data-name={v.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									<RowTitle name={v.name}>
										<StatusBadge
											tone={v.inUse ? 'ok' : 'muted'}
											text={v.inUse ? m.docker_in_use() : m.docker_unused()}
										/>
									</RowTitle>
									<span class="text-sm text-muted-foreground">{v.driver}</span>
								</div>
							</Table.Cell>
							<Table.Cell class="hidden font-mono text-sm break-all md:table-cell">
								{v.mountpoint}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<DangerIconButton
									label={m.docker_volume_remove_label({ name: v.name })}
									disabled={v.inUse}
									reason={m.docker_error_volume_in_use()}
									onclick={() => (active = { kind: 'removeVolume', volume: v })}
								/>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
