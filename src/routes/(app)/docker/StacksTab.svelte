<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import CircleArrowUpIcon from '@lucide/svelte/icons/circle-arrow-up';
	import GitBranchIcon from '@lucide/svelte/icons/git-branch';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import LayersIcon from '@lucide/svelte/icons/layers';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SiteLinks from '#lib/components/app/SiteLinks.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		isRunning,
		stackSites,
		stackTargets,
		stateTone,
		type ActiveDocker,
		type StackSummary
	} from '#lib/docker.js';
	import { stateLabel } from '#lib/docker-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import WallsCards from '#lib/components/walls/WallsCards.svelte';
	import type { WallsView } from '#lib/walls.js';
	import { href } from '#lib/href.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		stacks,
		walls,
		active = $bindable(null)
	}: {
		stacks: readonly StackSummary[];
		walls: Record<string, WallsView>;
		active: ActiveDocker;
	} = $props();

	const running = (s: StackSummary) => s.containers.filter((c) => isRunning(c.state)).length;
	const tone = (s: StackSummary) =>
		s.containers.length === 0 ? 'muted' : running(s) === s.containers.length ? 'ok' : 'warn';
	const summary = (s: StackSummary): string =>
		!s.read
			? m.docker_stack_unread()
			: s.containers.length === 0
				? m.docker_stack_down()
				: m.docker_stack_running({ running: running(s), total: s.containers.length });

	/** The stack whose outgoing traffic is open in a window. */
	let limits = $state<string | null>(null);
	const limitsView = $derived(limits === null ? undefined : walls[limits]);
	let query = $state(addressQuery());
</script>

{#snippet stackCell(s: StackSummary)}
	<RowTitle name={s.name} href={s.built ? href(`/docker/apps/${s.name}`) : undefined}>
		<StatusBadge tone={tone(s)} text={summary(s)} />
		{#if s.containers.some((c) => c.imageUpdate)}
			<StatusBadge tone="info" text={m.docker_image_update()} />
		{/if}
		{#if walls[s.name]?.egress.limited}
			<StatusBadge tone="info" text={m.egress_badge()} />
		{/if}
	</RowTitle>
	<span class="text-sm wrap-anywhere text-muted-foreground">
		{s.services.join(', ')}
	</span>
	<SiteLinks sites={stackSites(s)} />
{/snippet}

{#snippet containersCell(s: StackSummary)}
	<div class="flex flex-wrap gap-x-3 gap-y-1.5">
		{#each s.containers as c (c.id)}
			<a
				class="tap inline-flex items-center gap-1.5 text-sm hover:underline"
				href={href(`/docker/${c.id}`)}
			>
				<StatusBadge tone={stateTone(c.state)} text={stateLabel(c.state)} />
				<span class="wrap-anywhere">{c.name}</span>
			</a>
		{:else}
			<Muted as="span">{s.read ? m.docker_value_none() : m.docker_stack_unread()}</Muted>
		{/each}
	</div>
{/snippet}

<SectionCard title={m.docker_stacks_title()} description={m.docker_stacks_desc()}>
	{#snippet tools()}
		<SearchField
			count={stacks.length}
			id="stack-filter"
			label={m.docker_stacks_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="docker" />
		<AddButton label={m.docker_stack_create()} onclick={() => (active = { kind: 'createStack' })} />
		<HeaderIconButton
			label={m.images_create()}
			icon={GitBranchIcon}
			onclick={() => (active = { kind: 'createImage' })}
		/>
	{/snippet}

	<RecordTable
		label={m.docker_stacks_table()}
		testid="stacks-table"
		items={stacks}
		empty={{
			icon: LayersIcon,
			title: m.docker_stacks_empty_title(),
			description: m.docker_stacks_empty_desc()
		}}
		{query}
		match={(s: StackSummary) => [s.name, ...s.services, ...stackSites(s).flatMap((x) => x.domains)]}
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
				{#if !s.built}
					<RowMenuItem
						icon={PencilIcon}
						label={m.action_edit()}
						onselect={() => (active = { kind: 'editStack', stack: s })}
					/>
				{/if}
				<RowMenuItem
					icon={GlobeIcon}
					label={m.docker_site_add()}
					disabled={stackTargets(s).length === 0}
					onselect={() => (active = { kind: 'addSite', targets: stackTargets(s) })}
				/>
				{#if walls[s.name]}
					<RowMenuItem
						icon={ShieldIcon}
						label={m.egress_menu()}
						onselect={() => (limits = s.name)}
					/>
				{/if}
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
				{#if !s.built}
					<RowMenuItem
						icon={CircleArrowUpIcon}
						label={m.docker_update()}
						disabled={s.containers.length === 0}
						onselect={() => (active = { kind: 'stackVerb', stack: s, verb: 'update' })}
					/>
				{/if}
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
</SectionCard>

<Dialog.Root bind:open={() => limits !== null, (o) => !o && (limits = null)}>
	<Dialog.Content size="md">
		{#if limitsView}
			<Dialog.Header>
				<Dialog.Title>{m.egress_window_title({ name: limitsView.egress.id })}</Dialog.Title>
				<Dialog.Description>{m.reach_window_desc()}</Dialog.Description>
			</Dialog.Header>
			<!-- a block of its own: the cards shrank to the height of the window and lost their buttons -->
			<div class="grid min-w-0 gap-4"><WallsCards walls={limitsView} /></div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
