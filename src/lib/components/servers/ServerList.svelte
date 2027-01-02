<script lang="ts">
	// This server and the others it watches: how each one is doing, and the way to its own panel.
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import InfoIcon from '@lucide/svelte/icons/info';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RadarIcon from '@lucide/svelte/icons/radar';
	import ServerIcon from '@lucide/svelte/icons/server';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { routeAction } from '#lib/action-url.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { share, type ServerState, type ServerView } from '#lib/servers.js';
	import { toast } from '#lib/toast.js';
	import ServerAdd from '#lib/components/servers/ServerAdd.svelte';
	import ServerDetails from '#lib/components/servers/ServerDetails.svelte';
	import ServerFields from '#lib/components/servers/ServerFields.svelte';
	import ServerParts from '#lib/components/servers/ServerParts.svelte';
	import ServerRollout from '#lib/components/servers/ServerRollout.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import ServerSetup from '#lib/components/servers/ServerSetup.svelte';

	let { servers, onrefresh }: { servers: readonly ServerView[]; onrefresh: () => Promise<void> } =
		$props();

	let query = $state('');
	let adding = $state(false);
	let editing = $state<ServerView | null>(null);
	let removing = $state<ServerView | null>(null);
	let viewing = $state<ServerView | null>(null);
	let opening = $state<ServerView | null>(null);
	let parts = $state<ServerView | null>(null);
	let updating = $state(false);

	/** This server first, then group by group; those in none come last. */
	const sorted = $derived(
		[...servers].sort(
			(a, b) =>
				Number(a.id !== null) - Number(b.id !== null) ||
				Number(a.group === '') - Number(b.group === '') ||
				a.group.localeCompare(b.group) ||
				a.name.localeCompare(b.name)
		)
	);

	const stateLabels: Record<ServerState, () => string> = {
		unknown: m.servers_state_unknown,
		up: m.servers_state_up,
		down: m.servers_state_down,
		refused: m.servers_state_refused,
		changed: m.servers_state_changed
	};
	const tones: Record<ServerState, Tone> = {
		unknown: 'info',
		up: 'ok',
		down: 'err',
		refused: 'err',
		changed: 'err'
	};
	const stateOf = (s: ServerView): { tone: Tone; text: string } =>
		s.unsure
			? { tone: 'warn', text: m.servers_state_unsure() }
			: { tone: tones[s.state], text: stateLabels[s.state]() };

	const verbs = new RowActions();
	const check = (s: ServerView) =>
		verbs.run(routeAction('/servers', 'check'), { id: s.id ?? '' }, () =>
			m.servers_checked({ name: s.name })
		);
	const saved = (data: Record<string, unknown>): void => {
		toast.success(m.servers_saved({ name: typeof data.name === 'string' ? data.name : '' }));
		adding = false;
		editing = null;
	};
	/** Figures of a server that does not answer are old: they are in its details, with their time. */
	const now = (s: ServerView) => (s.state === 'up' ? s.figures : null);
</script>

{#snippet nameCell(s: ServerView)}
	<RowTitle name={s.name}>
		{#if s.id === null}
			<StatusBadge tone="info" icon={false} text={m.servers_this()} />
		{:else}
			<StatusBadge {...stateOf(s)} />
		{/if}
		{#if s.group}<StatusBadge tone="muted" icon={false} text={s.group} />{/if}
		{#if s.firstAccount}<StatusBadge tone="warn" text={m.servers_state_new()} />{/if}
		{#if now(s)?.openAlerts}
			<StatusBadge tone="warn" text={m.servers_alerts({ count: now(s)?.openAlerts ?? 0 })} />
		{/if}
		{#if now(s)?.panelUpdate}
			<StatusBadge
				tone="info"
				icon={false}
				text={m.servers_update({ version: now(s)?.panelUpdate ?? '' })}
			/>
		{/if}
	</RowTitle>
	<Muted as="div">
		<span class="wrap-anywhere">
			{s.url ?? m.servers_version({ version: s.figures?.version ?? '' })}
			{#if (s.state !== 'up' || s.unsure) && s.lastError}· {s.lastError}{/if}
		</span>
	</Muted>
{/snippet}
{#snippet cpuCell(s: ServerView)}
	{@const f = now(s)}
	{f?.cpuPct != null ? formatPercent(f.cpuPct) : m.docker_value_none()}
{/snippet}
{#snippet memoryCell(s: ServerView)}
	{@const f = now(s)}
	{f?.memory ? formatPercent(share(f.memory)) : m.docker_value_none()}
{/snippet}
{#snippet diskCell(s: ServerView)}
	{@const f = now(s)}
	{f ? formatPercent(share(f.disk)) : m.docker_value_none()}
{/snippet}

<div class="flex flex-wrap items-center justify-end gap-2">
	<SearchField
		count={servers.length}
		id="servers-filter"
		label={m.servers_filter()}
		address={false}
		bind:value={query}
	/>
	<RefreshButton {onrefresh} />
	{#if servers.some((s) => s.id && s.figures?.panelUpdate)}
		<Button variant="secondary" class="tap" onclick={() => (updating = true)}>
			{m.servers_rollout()}
		</Button>
	{/if}
	<AddButton label={m.servers_add()} onclick={() => (adding = true)} />
</div>
<RecordTable
	label={m.servers_title()}
	items={sorted}
	{query}
	match={(s: ServerView) => [s.name, s.group, s.url ?? '', s.figures?.hostname ?? '']}
	empty={{ icon: ServerIcon, title: m.servers_title() }}
	rowKey={(s: ServerView) => s.id ?? 'this'}
	row={(s: ServerView) => ({ 'data-testid': 'server-row', 'data-state': s.state })}
	columns={[
		{ label: m.servers_col_server(), main: true, wrap: true, cell: nameCell },
		{ label: m.servers_col_cpu(), hideBelow: 'sm', cell: cpuCell },
		{ label: m.servers_col_memory(), hideBelow: 'sm', cell: memoryCell },
		{ label: m.servers_col_disk(), hideBelow: 'md', cell: diskCell }
	]}
>
	{#snippet actions(s: ServerView)}
		{#if s.url}
			<RowIconButton
				label={m.servers_open({ name: s.name })}
				icon={ExternalLinkIcon}
				href={s.url}
				external
			/>
		{/if}
		<RowMenu look label={m.sites_row_menu({ name: s.name })}>
			<RowMenuItem
				look
				icon={InfoIcon}
				label={m.servers_details()}
				onselect={() => (viewing = s)}
			/>
			{#if s.firstAccount}
				<RowMenuItem icon={KeyRoundIcon} label={m.servers_setup()} onselect={() => (opening = s)} />
			{/if}
			{#if s.id}
				<RowMenuItem look icon={BoxesIcon} label={m.servers_parts()} onselect={() => (parts = s)} />
				<RowMenuItem icon={RadarIcon} label={m.servers_check()} onselect={() => void check(s)} />
				<RowMenuItem icon={PencilIcon} label={m.action_edit()} onselect={() => (editing = s)} />
				<RowMenuItem
					icon={Trash2Icon}
					label={m.servers_remove()}
					danger
					onselect={() => (removing = s)}
				/>
			{/if}
		</RowMenu>
	{/snippet}
</RecordTable>

<ServerAdd bind:open={adding} onsaved={saved} />

<FormDialog
	bind:open={() => editing !== null, (open) => !open && (editing = null)}
	title={m.servers_edit_title({ name: editing?.name ?? '' })}
	description={m.servers_edit_desc()}
	action={routeAction('/servers', 'save')}
	fields={{ id: editing?.id ?? '' }}
	submitLabel={m.action_save()}
	onsuccess={saved}
>
	{#snippet children(errors: Record<string, string>)}
		{#if editing}<ServerFields server={editing} {errors} />{/if}
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={() => removing !== null, (open) => !open && (removing = null)}
	danger
	title={m.servers_remove_title({ name: removing?.name ?? '' })}
	description={m.servers_remove_desc()}
	action={routeAction('/servers', 'remove')}
	fields={{ id: removing?.id ?? '' }}
	submitLabel={m.servers_remove_submit()}
	onsuccess={() => {
		toast.success(m.servers_removed({ name: removing?.name ?? '' }));
		removing = null;
	}}
/>

<ServerDetails bind:server={viewing} />
<ServerSetup bind:server={opening} />
<ServerParts bind:server={parts} />
<ServerRollout bind:open={updating} {servers} />
