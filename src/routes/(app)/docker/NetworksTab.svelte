<script lang="ts">
	import NetworkIcon from '@lucide/svelte/icons/network';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveDocker, NetworkSummary } from '#lib/docker.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let {
		networks,
		active = $bindable(null)
	}: { networks: readonly NetworkSummary[]; active: ActiveDocker } = $props();

	const removable = (n: NetworkSummary) =>
		!n.builtin && n.name !== 'atc' && n.containers.length === 0;
	const protectedNetwork = (n: NetworkSummary) => n.builtin || n.name === 'atc';

	let query = $state('');
	const visible = $derived(
		networks.filter((n) => matchesQuery(query, n.name, n.driver, n.subnet, ...n.containers))
	);
</script>

{#snippet networkCell(n: NetworkSummary)}
	<RowTitle name={n.name}>
		{#if n.builtin}
			<StatusBadge tone="muted" text={m.docker_network_builtin()} />
		{:else if n.managed}
			<StatusBadge tone="info" text={m.docker_managed()} />
		{/if}
		{#if n.internal}
			<StatusBadge tone="warn" text={m.docker_network_internal()} />
		{/if}
	</RowTitle>
	<span class="text-sm text-muted-foreground">{n.driver}</span>
{/snippet}

{#snippet containersCell(n: NetworkSummary)}
	{#if n.containers.length > 0}
		<div class="min-w-48 break-words whitespace-normal lg:min-w-96">{n.containers.join(', ')}</div>
	{:else}
		<span class="text-muted-foreground">{m.docker_value_none()}</span>
	{/if}
{/snippet}

<Card.Root>
	<ListHeader title={m.docker_networks_title()} description={m.docker_networks_desc()}>
		{#if networks.length > 0}
			<SearchField
				id="network-filter"
				label={m.docker_networks_filter_label()}
				bind:value={query}
			/>
		{/if}
		<RefreshButton scope="docker" />
		<AddButton
			label={m.docker_network_create()}
			onclick={() => (active = { kind: 'createNetwork' })}
		/>
	</ListHeader>
	<Card.Content>
		{#if networks.length === 0}
			<EmptyState
				icon={NetworkIcon}
				title={m.docker_networks_empty_title()}
				description={m.docker_networks_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<RecordTable
				label={m.docker_networks_table()}
				testid="networks-table"
				items={visible}
				rowKey={(n: NetworkSummary) => n.id}
				row={(n: NetworkSummary) => ({ 'data-testid': 'network-row', 'data-name': n.name })}
				columns={[
					{ label: m.docker_col_network(), main: true, cell: networkCell },
					{
						label: m.docker_col_subnet(),
						hideBelow: 'md',
						mono: true,
						text: (n: NetworkSummary) => n.subnet ?? m.docker_value_none()
					},
					{ label: m.docker_col_containers(), hideBelow: 'sm', cell: containersCell }
				]}
			>
				{#snippet actions(n: NetworkSummary)}
					{#if !protectedNetwork(n)}
						<Button
							variant="ghost"
							size="icon"
							class="tap"
							aria-label={m.docker_network_edit_label({ name: n.name })}
							title={removable(n)
								? m.docker_network_edit_label({ name: n.name })
								: m.docker_error_network_in_use({ count: n.containers.length })}
							disabled={!removable(n)}
							onclick={() => (active = { kind: 'editNetwork', network: n })}
						>
							<PencilIcon />
						</Button>
						<DangerIconButton
							label={m.docker_network_remove_label({ name: n.name })}
							disabled={!removable(n)}
							reason={m.docker_error_network_in_use({ count: n.containers.length })}
							onclick={() => (active = { kind: 'removeNetwork', network: n })}
						/>
					{/if}
				{/snippet}
			</RecordTable>
		{/if}
	</Card.Content>
</Card.Root>
