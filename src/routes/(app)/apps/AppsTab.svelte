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
	import SearchField from '#lib/components/app/SearchField.svelte';
	import { canControl, statusKey, statusTone, type ActiveApp, type AppSummary } from '#lib/apps.js';
	import { formatBytes, formatDuration, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { statusLabels } from '#lib/apps-labels.js';

	let { apps, active = $bindable(null) }: { apps: readonly AppSummary[]; active: ActiveApp } =
		$props();

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);

	let query = $state('');
	const visible = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return apps.filter(
			(a) =>
				q === '' ||
				a.name.toLowerCase().includes(q) ||
				a.id.includes(q) ||
				String(a.port).includes(q)
		);
	});
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.apps_list_title()}</h2></Card.Title>
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
			{m.apps_list_desc()}
		</Card.Description>
		{#if apps.length > 0}
			<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-stretch">
				<SearchField id="app-filter" label={m.apps_filter_label()} bind:value={query} />
			</Card.Action>
		{/if}
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		{#if apps.length === 0}
			<EmptyState icon={BoxesIcon} title={m.apps_empty_title()} description={m.apps_empty_desc()} />
		{:else}
			{#if visible.length === 0}
				<EmptyState title={m.apps_filter_empty_title()} description={m.apps_filter_empty_desc()} />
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
										<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
											<a
												class="tap flex min-w-0 items-center font-medium break-all hover:underline"
												href={href(`/apps/${a.id}`)}
											>
												{a.name}
											</a>
											<span data-testid="app-status" data-status={key}>
												<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
											</span>
										</div>
										<div class="min-w-0 text-sm text-muted-foreground">
											<span data-testid="app-port">{m.apps_port({ port: a.port })}</span>
											<span class="whitespace-nowrap">
												· {a.nodeVersion ?? m.apps_node_system()}
											</span>
										</div>
										{#if a.process && key === 'online'}
											<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
												<span class="text-sm text-muted-foreground" data-testid="app-usage">
													{m.apps_usage({
														memory: formatBytes(a.process.memoryBytes),
														cpu: formatPercent(a.process.cpuPct),
														restarts: a.process.restarts,
														uptime: formatDuration((a.process.uptimeMs ?? 0) / 1000)
													})}
												</span>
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
