<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import LayersIcon from '@lucide/svelte/icons/layers';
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
	import { isRunning, stateTone, type ActiveDocker, type StackSummary } from '#lib/docker.js';
	import { stateLabel } from '#lib/docker-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';

	let {
		stacks,
		active = $bindable(null)
	}: { stacks: readonly StackSummary[]; active: ActiveDocker } = $props();

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);
	const running = (s: StackSummary) => s.containers.filter((c) => isRunning(c.state)).length;
	const tone = (s: StackSummary) =>
		s.containers.length === 0 ? 'muted' : running(s) === s.containers.length ? 'ok' : 'warn';
	const summary = (s: StackSummary): string =>
		s.containers.length === 0
			? m.docker_stack_down()
			: m.docker_stack_running({ running: running(s), total: s.containers.length });

	let query = $state('');
	const visible = $derived(stacks.filter((s) => matchesQuery(query, s.name, ...s.services)));
</script>

<Card.Root>
	<ListHeader title={m.docker_stacks_title()} description={m.docker_stacks_desc()}>
		{#if stacks.length > 0}
			<SearchField id="stack-filter" label={m.docker_stacks_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="docker" />
		<AddButton label={m.docker_stack_create()} onclick={() => (active = { kind: 'createStack' })} />
	</ListHeader>
	<Card.Content>
		{#if stacks.length === 0}
			<EmptyState
				icon={LayersIcon}
				title={m.docker_stacks_empty_title()}
				description={m.docker_stacks_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<Table.Root aria-label={m.docker_stacks_table()} data-testid="stacks-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.docker_col_stack()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.docker_col_containers()}</Table.Head>
						<Table.Head class="hidden lg:table-cell">{m.docker_col_updated()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as s (s.name)}
						<Table.Row data-testid="stack-row" data-name={s.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									<RowTitle name={s.name}>
										<StatusBadge tone={tone(s)} text={summary(s)} />
									</RowTitle>
									<span class="text-sm break-all text-muted-foreground">
										{s.services.join(', ')}
									</span>
								</div>
							</Table.Cell>
							<Table.Cell class="hidden md:table-cell">
								<div class="flex flex-wrap gap-x-3 gap-y-1.5">
									{#each s.containers as c (c.id)}
										<a
											class="tap inline-flex items-center gap-1.5 text-sm hover:underline"
											href={href(`/docker/${c.id}`)}
										>
											<StatusBadge tone={stateTone(c.state)} text={stateLabel(c.state)} />
											<span class="break-all">{c.name}</span>
										</a>
									{:else}
										<span class="text-sm text-muted-foreground">{m.docker_value_none()}</span>
									{/each}
								</div>
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap lg:table-cell">
								{formatDateTime(s.updatedAt)}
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
												aria-label={m.docker_row_menu({ name: s.name })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										<DropdownMenu.Item
											class="tap"
											onSelect={() => (active = { kind: 'editStack', stack: s })}
										>
											<PencilIcon />{m.docker_stack_edit()}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											class="tap"
											onSelect={() => (active = { kind: 'stackVerb', stack: s, verb: 'up' })}
										>
											<PlayIcon />{m.docker_stack_up()}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											class="tap"
											onSelect={() => (active = { kind: 'stackVerb', stack: s, verb: 'restart' })}
										>
											<RotateCwIcon />{m.docker_stack_restart()}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											class="tap"
											onSelect={() => (active = { kind: 'stackVerb', stack: s, verb: 'pull' })}
										>
											<DownloadIcon />{m.docker_stack_pull()}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											class="tap"
											disabled={s.containers.length === 0}
											onSelect={() => (active = { kind: 'stackVerb', stack: s, verb: 'down' })}
										>
											<SquareIcon />{m.docker_stack_downverb()}
										</DropdownMenu.Item>
										<DropdownMenu.Separator />
										<DropdownMenu.Item
											class="tap"
											variant="destructive"
											onSelect={() => (active = { kind: 'deleteStack', stack: s })}
										>
											<Trash2Icon />{m.docker_stack_delete()}
										</DropdownMenu.Item>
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
