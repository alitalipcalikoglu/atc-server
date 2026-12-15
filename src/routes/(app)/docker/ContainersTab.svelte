<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import BoxIcon from '@lucide/svelte/icons/box';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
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
			<Table.Root aria-label={m.docker_containers_table()} data-testid="containers-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.docker_col_container()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.docker_col_usage()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as c (c.id)}
						{@const ports = formatPorts(c.ports)}
						<Table.Row data-testid="container-row" data-name={c.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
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
								</div>
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap md:table-cell">
								{#if c.stats}
									{m.docker_usage({
										cpu: formatPercent(c.stats.cpuPct),
										memory: formatBytes(c.stats.memoryBytes)
									})}
								{:else}
									<span class="text-muted-foreground">{m.docker_value_none()}</span>
								{/if}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="outline"
												size="icon"
												class="tap"
												aria-label={m.docker_row_menu({ name: c.name })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										<DropdownMenu.Item class="tap">
											{#snippet child({ props })}
												<a {...props} href={href(`/docker/${c.id}?tab=logs`)}>
													<FileTextIcon />{m.docker_logs()}
												</a>
											{/snippet}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											class="tap"
											onSelect={() => (active = { kind: 'restart', container: c })}
										>
											<RotateCwIcon />{m.docker_restart()}
										</DropdownMenu.Item>
										{#if isRunning(c.state)}
											<DropdownMenu.Item
												class="tap"
												onSelect={() => (active = { kind: 'stop', container: c })}
											>
												<SquareIcon />{m.docker_stop()}
											</DropdownMenu.Item>
										{:else}
											<DropdownMenu.Item
												class="tap"
												onSelect={() => (active = { kind: 'start', container: c })}
											>
												<PlayIcon />{m.docker_start()}
											</DropdownMenu.Item>
										{/if}
										<DropdownMenu.Separator />
										{#if c.managed}
											<DropdownMenu.Item class="tap">
												{#snippet child({ props })}
													<a
														{...props}
														href={href(c.databaseId ? `/databases/${c.databaseId}` : '/databases')}
													>
														<DatabaseIcon />{m.docker_manage_in_databases()}
													</a>
												{/snippet}
											</DropdownMenu.Item>
										{:else}
											{#if !c.stack}
												<DropdownMenu.Item class="tap">
													{#snippet child({ props })}
														<a {...props} href={href(`/docker/${c.id}?edit=1`)}>
															<PencilIcon />{m.docker_edit()}
														</a>
													{/snippet}
												</DropdownMenu.Item>
											{/if}
											<DropdownMenu.Item
												class="tap"
												variant="destructive"
												onSelect={() => (active = { kind: 'remove', container: c })}
											>
												<Trash2Icon />{m.docker_remove()}
											</DropdownMenu.Item>
										{/if}
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
