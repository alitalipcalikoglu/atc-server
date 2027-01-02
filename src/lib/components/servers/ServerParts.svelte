<script lang="ts">
	// The apps, containers and services of another server, as it says now, and their start and stop.
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import ServerIcon from '@lucide/svelte/icons/server';
	import SquareIcon from '@lucide/svelte/icons/square';
	import { routeAction } from '#lib/action-url.js';
	import type { Replies } from '#lib/api-replies.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { getJson } from '#lib/get-json.js';
	import { Latest } from '#lib/latest.js';
	import { mayChange } from '#lib/may-change.js';
	import * as m from '#lib/paraglide/messages.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import {
		PART_KINDS,
		PART_SECTION,
		type PartAction,
		type PartKind,
		type ServerPart,
		type ServerView
	} from '#lib/servers.js';
	import { stateLabel } from '#lib/service-labels.js';
	import { activeTone, isActionAllowed } from '#lib/services.js';

	let { server = $bindable(null) }: { server: ServerView | null } = $props();

	let kind = $state<PartKind>('apps');
	/** The list on the screen stays until the next one is there. */
	let shown = $state.raw<{ kind: PartKind; parts: ServerPart[] } | null>(null);
	let problem = $state<string | null>(null);
	let query = $state('');
	let asking = $state<{ part: ServerPart; action: 'stop' | 'restart' } | null>(null);
	const asked = new Latest();
	const verbs = new RowActions();

	const kinds: Record<PartKind, () => string> = {
		apps: m.nav_apps,
		containers: m.servers_parts_containers,
		services: m.api_section_services
	};
	const may = $derived(
		mayChange() && (server?.figures?.scopes?.includes(`${PART_SECTION[kind]}:write`) ?? false)
	);

	async function load(): Promise<void> {
		const of = kind;
		const url = `/api/servers/${server?.id ?? ''}/${of}`;
		try {
			const got = await asked.run((signal) => getJson<Replies['servers/parts']>(url, { signal }));
			if (!got) return;
			problem = 'error' in got.value ? got.value.error : null;
			shown = 'parts' in got.value ? { kind: of, parts: got.value.parts } : null;
		} catch {
			problem = m.dialog_load_failed();
		}
	}
	whenOpened(
		() => server,
		() => {
			kind = 'apps';
			shown = null;
			problem = null;
			query = '';
			void load();
		},
		() => asked.cancel()
	);
	async function run(part: ServerPart, action: PartAction): Promise<void> {
		const said = {
			start: m.services_done_start,
			stop: m.services_done_stop,
			restart: m.services_done_restart
		};
		await verbs.run(
			routeAction('/servers', 'part'),
			{ id: server?.id ?? '', kind: shown?.kind ?? kind, part: part.id, action },
			() => said[action]({ name: part.name }),
			{ key: part.id }
		);
		await load();
	}
</script>

{#snippet nameCell(p: ServerPart)}
	<RowTitle name={p.name}>
		<StatusBadge tone={activeTone(p.state)} text={stateLabel(p.state)} />
	</RowTitle>
	<Muted as="div"><span class="wrap-anywhere">{p.detail}</span></Muted>
{/snippet}

<ViewDialog
	bind:open={() => server !== null, (open) => !open && (server = null)}
	title={m.servers_parts_title({ name: server?.name ?? '' })}
	description={m.servers_parts_desc()}
	size="lg"
	testid="server-parts"
>
	<div class="flex h-[60vh] min-w-0 flex-col gap-4 overflow-y-auto">
		<div class="flex flex-wrap items-center gap-2">
			<SegmentedControl
				label={m.servers_parts_kind()}
				value={kind}
				options={PART_KINDS.map((value) => ({ value, label: kinds[value]() }))}
				onchange={(v: PartKind) => {
					kind = v;
					query = '';
					void load();
				}}
			/>
			<div class="ml-auto flex items-center gap-2">
				<SearchField
					count={shown?.parts.length ?? 0}
					id="server-parts-filter"
					label={m.servers_parts_filter()}
					address={false}
					bind:value={query}
				/>
				<RefreshButton onrefresh={load} />
			</div>
		</div>
		{#if problem}<Notice tone="err">{problem}</Notice>{/if}
		{#if shown}
			{#if !may && mayChange()}<Notice tone="info">
					{server?.figures?.scopes ? m.servers_parts_read_only() : m.servers_parts_old()}
				</Notice>{/if}
			<RecordTable
				label={kinds[shown.kind]()}
				items={shown.parts}
				{query}
				match={(p: ServerPart) => [p.name, p.detail]}
				empty={{ icon: ServerIcon, title: m.servers_parts_none() }}
				rowKey={(p: ServerPart) => p.id}
				row={(p: ServerPart) => ({ 'data-testid': 'server-part', 'data-state': p.state })}
				columns={[{ label: m.servers_col_part(), main: true, wrap: true, cell: nameCell }]}
				headless
			>
				{#snippet actions(p: ServerPart)}
					{#if may}
						<RowMenu label={m.sites_row_menu({ name: p.name })} disabled={verbs.busy(p.id)}>
							{#if p.state === 'active' || p.state === 'activating'}
								<RowMenuItem
									icon={RotateCwIcon}
									label={m.servers_part_restart()}
									onselect={() => (asking = { part: p, action: 'restart' })}
								/>
								{#if isActionAllowed(p.id, 'stop')}
									<RowMenuItem
										icon={SquareIcon}
										label={m.servers_part_stop()}
										danger
										onselect={() => (asking = { part: p, action: 'stop' })}
									/>
								{/if}
							{:else}
								<RowMenuItem
									icon={PlayIcon}
									label={m.services_action_start()}
									onselect={() => void run(p, 'start')}
								/>
							{/if}
						</RowMenu>
					{/if}
				{/snippet}
			</RecordTable>
		{:else if !problem}
			<DialogLoading />
		{/if}
	</div>
</ViewDialog>

<ConfirmButton
	bind:open={() => asking !== null, (open) => !open && (asking = null)}
	trigger={false}
	label={m.servers_part_stop()}
	title={asking?.action === 'stop'
		? m.services_confirm_stop_title({ name: asking.part.name })
		: m.services_confirm_restart_title({ name: asking?.part.name ?? '' })}
	description={asking?.action === 'stop'
		? m.servers_part_stop_desc({ name: asking.part.name, server: server?.name ?? '' })
		: m.servers_part_restart_desc({ name: asking?.part.name ?? '', server: server?.name ?? '' })}
	confirmLabel={asking?.action === 'stop'
		? m.services_confirm_stop()
		: m.services_confirm_restart()}
	onconfirm={() => (asking ? run(asking.part, asking.action) : undefined)}
/>
