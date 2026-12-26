<script lang="ts">
	// Adds apps, stacks and containers to what stops during a backup. Hundreds can be there: the
	// list is searched on the server and comes a page at a time; the ticks survive a new search.
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import LoadMore from '#lib/components/app/LoadMore.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import { pauseKindLabel } from './pause-labels.js';
	import type { PauseChoice, PauseKind, PausePage } from '#lib/backups.js';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	type Kind = 'all' | PauseKind;
	let query = $state('');
	let kind = $state<Kind>('all');
	let selected = $state<string[]>([]);
	/** What the list shows; the old one stays while the next search runs. */
	let shown = $state.raw<PausePage | null>(null);
	let items = $state.raw<PauseChoice[]>([]);
	let asked = 0;

	async function fetchPage(offset: number, quiet = false): Promise<PausePage | null> {
		const p = new URLSearchParams([
			['q', query.trim()],
			['offset', String(offset)],
			...(kind === 'all' ? [] : [['kind', kind]])
		]);
		try {
			return await getJson<Replies['backups/pausable']>(`/api/backups/pausable?${p.toString()}`);
		} catch {
			// the next page says so at the end of the list; a first page has no list to say it in
			if (!quiet) toast.error(m.list_load_more_failed());
			return null;
		}
	}
	// a search or a kind: one request after a short pause in typing
	$effect(() => {
		if (!open) return;
		void query;
		void kind;
		const ticket = ++asked;
		const timer = setTimeout(
			() =>
				void fetchPage(0).then((page) => {
					if (!page || ticket !== asked) return;
					shown = page;
					items = page.items;
				}),
			// (not followed: the page this asks for sets it, which asked again without end)
			untrack(() => shown) ? 300 : 0
		);
		return () => clearTimeout(timer);
	});
	async function more(): Promise<boolean> {
		const ticket = asked;
		if (shown?.next == null) return true;
		const page = await fetchPage(shown.next, true);
		if (ticket !== asked) return true;
		if (!page) return false;
		shown = page;
		items = [...items, ...page.items];
		return true;
	}

	const counts = $derived(shown?.counts ?? { app: 0, stack: 0, container: 0 });
	const kinds = $derived<{ value: Kind; label: string }[]>([
		{
			value: 'all',
			label: m.backup_pause_kind_all({ count: counts.app + counts.stack + counts.container })
		},
		{ value: 'app', label: m.backup_pause_kind_app({ count: counts.app }) },
		{ value: 'stack', label: m.backup_pause_kind_stack({ count: counts.stack }) },
		{ value: 'container', label: m.backup_pause_kind_container({ count: counts.container }) }
	]);
	const options = $derived(
		items.map((c) => ({
			value: c.target,
			label: m.backup_pause_choice({ name: c.name, kind: pauseKindLabel(c.kind) })
		}))
	);
	const reset = (): void => {
		query = '';
		kind = 'all';
		selected = [];
		shown = null;
		items = [];
	};
</script>

<FormDialog
	bind:open={
		() => open,
		(v) => {
			open = v;
			if (!v) reset();
		}
	}
	size="md"
	title={m.backup_pause_add_title()}
	description={m.backup_pause_add_desc()}
	action={act('planPauseMany')}
	fields={{ targets: JSON.stringify(selected), value: 'true' }}
	submitLabel={m.backup_pause_add_submit({ count: selected.length })}
	disabled={selected.length === 0}
	onsuccess={(d: Record<string, unknown>) => {
		// the window may have closed (and forgotten the ticks) already: the server says how many
		toast.success(m.backup_pause_added({ count: Number(d.count) || 0 }));
		reset();
	}}
>
	<div class="flex flex-wrap items-center gap-2">
		<SearchField
			id="pause-search"
			address={false}
			label={m.backup_pause_search()}
			count={1}
			bind:value={query}
		/>
		<SegmentedControl
			value={kind}
			options={kinds}
			label={m.backup_pause_kind_label()}
			onchange={(v: Kind) => (kind = v)}
		/>
	</div>
	{#if shown && items.length === 0}
		<EmptyState title={m.backup_pause_add_none()} description={m.backup_pause_add_none_desc()} />
	{:else}
		<div class="max-h-[50vh] min-h-24 overflow-y-auto" data-testid="pause-choices">
			<CheckboxList id="pause-choice" {options} bind:selected />
			<LoadMore more={shown?.next != null} load={more} />
		</div>
	{/if}
	{#if selected.length > 0}
		<Muted>{m.backup_pause_selected({ count: selected.length })}</Muted>
	{/if}
</FormDialog>
