<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import LayersIcon from '@lucide/svelte/icons/layers';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import * as Card from '#lib/components/ui/card/index.js';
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
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';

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

{#snippet stackCell(s: StackSummary)}
	<RowTitle name={s.name}>
		<StatusBadge tone={tone(s)} text={summary(s)} />
	</RowTitle>
	<span class="text-sm break-all text-muted-foreground">
		{s.services.join(', ')}
	</span>
{/snippet}

{#snippet containersCell(s: StackSummary)}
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
{/snippet}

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
			<RecordTable
				label={m.docker_stacks_table()}
				testid="stacks-table"
				items={visible}
				rowKey={(s: StackSummary) => s.name}
				row={(s: StackSummary) => ({ 'data-testid': 'stack-row', 'data-name': s.name })}
				columns={[
					{ label: m.docker_col_stack(), main: true, cell: stackCell },
					{ label: m.docker_col_containers(), hideBelow: 'md', cell: containersCell },
					{
						label: m.docker_col_updated(),
						hideBelow: 'lg',
						text: (s: StackSummary) => formatDateTime(s.updatedAt)
					}
				]}
			>
				{#snippet actions(s: StackSummary)}
					<RowMenu label={m.docker_row_menu({ name: s.name })}>
						<RowMenuItem
							icon={PencilIcon}
							label={m.docker_stack_edit()}
							onselect={() => (active = { kind: 'editStack', stack: s })}
						/>
						<RowMenuItem
							icon={PlayIcon}
							label={m.docker_stack_up()}
							onselect={() => (active = { kind: 'stackVerb', stack: s, verb: 'up' })}
						/>
						<RowMenuItem
							icon={RotateCwIcon}
							label={m.docker_stack_restart()}
							onselect={() => (active = { kind: 'stackVerb', stack: s, verb: 'restart' })}
						/>
						<RowMenuItem
							icon={DownloadIcon}
							label={m.docker_stack_pull()}
							onselect={() => (active = { kind: 'stackVerb', stack: s, verb: 'pull' })}
						/>
						<RowMenuItem
							icon={SquareIcon}
							label={m.docker_stack_downverb()}
							disabled={s.containers.length === 0}
							onselect={() => (active = { kind: 'stackVerb', stack: s, verb: 'down' })}
						/>

						<RowMenuItem
							icon={Trash2Icon}
							label={m.docker_stack_delete()}
							danger
							onselect={() => (active = { kind: 'deleteStack', stack: s })}
						/>
					</RowMenu>
				{/snippet}
			</RecordTable>
		{/if}
	</Card.Content>
</Card.Root>
