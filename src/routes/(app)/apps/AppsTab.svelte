<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import { canControl, statusKey, statusTone, type ActiveApp, type AppSummary } from '#lib/apps.js';
	import { formatBytes, formatDuration, formatPercent } from '#lib/format.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { statusLabels } from '#lib/apps-labels.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';

	let { apps, active = $bindable(null) }: { apps: readonly AppSummary[]; active: ActiveApp } =
		$props();

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);

	let query = $state('');
	const visible = $derived(apps.filter((a) => matchesQuery(query, a.name, a.id, a.port)));
</script>

<Card.Root>
	<ListHeader title={m.apps_list_title()} description={m.apps_list_desc()}>
		{#if apps.length > 0}
			<SearchField id="app-filter" label={m.apps_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="apps" />
		<AddButton label={m.apps_new()} onclick={() => (active = { kind: 'create' })} />
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		{#if apps.length === 0}
			<EmptyState icon={BoxesIcon} title={m.apps_empty_title()} description={m.apps_empty_desc()} />
		{:else}
			{#if visible.length === 0}
				<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
			{:else}
				<Table.Root aria-label={m.apps_table_label()} data-testid="apps-table">
					<Table.Header>
						<Table.Row>
							<Table.Head>{m.apps_col_app()}</Table.Head>
							<Table.Head class="text-right">
								<span class="sr-only">{m.apps_col_actions()}</span>
							</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each visible as a (a.id)}
							{@const key = statusKey(a.process)}
							<Table.Row data-testid="app-row" data-id={a.id} data-name={a.name}>
								<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
									<div class="flex min-w-0 flex-col gap-1.5">
										<RowTitle name={a.name} href={href(`/apps/${a.id}`)}>
											<span data-testid="app-status" data-status={key}>
												<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
											</span>
											<span class="text-sm text-muted-foreground">
												<span data-testid="app-port">{m.apps_port({ port: a.port })}</span>
												<span class="whitespace-nowrap" data-testid="app-node">
													· {a.nodeVersion
														? m.apps_node_version({ version: a.nodeVersion })
														: m.apps_node_default()}
												</span>
											</span>
										</RowTitle>
										{#if a.process && key === 'online'}
											<div class="text-sm text-muted-foreground" data-testid="app-usage">
												{m.apps_usage({
													memory: formatBytes(a.process.memoryBytes),
													cpu: formatPercent(a.process.cpuPct),
													restarts: a.process.restarts,
													uptime: formatDuration((a.process.uptimeMs ?? 0) / 1000)
												})}
											</div>
										{/if}
									</div>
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
													aria-label={m.apps_row_menu({ name: a.name })}
												>
													<EllipsisIcon />
												</Button>
											{/snippet}
										</DropdownMenu.Trigger>
										<DropdownMenu.Content align="end">
											<DropdownMenu.Item class="tap">
												{#snippet child({ props })}
													<a {...props} href={href(`/apps/${a.id}`)}>
														<ExternalLinkIcon />{m.apps_open()}
													</a>
												{/snippet}
											</DropdownMenu.Item>
											{#if canControl(key)}
												<DropdownMenu.Item
													class="tap"
													onSelect={() => (active = { kind: 'restart', app: a })}
												>
													<RotateCwIcon />{m.apps_restart()}
												</DropdownMenu.Item>
												{#if key === 'online' || key === 'starting'}
													<DropdownMenu.Item
														class="tap"
														onSelect={() => (active = { kind: 'stop', app: a })}
													>
														<SquareIcon />{m.apps_stop()}
													</DropdownMenu.Item>
												{:else}
													<DropdownMenu.Item
														class="tap"
														onSelect={() => (active = { kind: 'start', app: a })}
													>
														<PlayIcon />{m.apps_start()}
													</DropdownMenu.Item>
												{/if}
											{/if}
											<DropdownMenu.Separator />
											<DropdownMenu.Item
												class="tap"
												variant="destructive"
												onSelect={() => (active = { kind: 'delete', app: a })}
											>
												<Trash2Icon />{m.apps_delete()}
											</DropdownMenu.Item>
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>
