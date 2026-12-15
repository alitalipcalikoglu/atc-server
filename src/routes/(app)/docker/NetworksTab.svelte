<script lang="ts">
	import NetworkIcon from '@lucide/svelte/icons/network';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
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
			<Table.Root aria-label={m.docker_networks_table()} data-testid="networks-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.docker_col_network()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.docker_col_subnet()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.docker_col_containers()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as n (n.id)}
						<Table.Row data-testid="network-row" data-name={n.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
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
								</div>
							</Table.Cell>
							<Table.Cell class="hidden font-mono text-sm md:table-cell">
								{n.subnet ?? m.docker_value_none()}
							</Table.Cell>
							<Table.Cell class="hidden text-sm sm:table-cell">
								{#if n.containers.length > 0}
									<span class="break-all">{n.containers.join(', ')}</span>
								{:else}
									<span class="text-muted-foreground">{m.docker_value_none()}</span>
								{/if}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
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
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
