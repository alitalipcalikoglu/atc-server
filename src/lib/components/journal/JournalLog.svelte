<script lang="ts">
	// The journal lines with the "live" switch: a server result fills it, the switch follows new
	// lines over SSE from the last one. Services › Journal and the service page show this one part.
	import { untrack } from 'svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LiveLogSwitch from '#lib/components/app/LiveLogSwitch.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { toLogRow } from '#lib/journal.js';
	import * as m from '#lib/paraglide/messages.js';
	import { JOURNAL_MAX_CLIENT_LINES, type LogRow } from '#lib/services.js';
	import type { JournalEntry } from '#lib/shared/agent/ops.js';
	import { LiveLog } from '#lib/live-log.svelte.js';

	let {
		entries,
		cursor = null,
		unit,
		priority,
		id,
		filterKey = '',
		logClass = 'h-[60vh] min-h-64'
	}: {
		entries: readonly JournalEntry[];
		/** Where the live stream goes on; the last entry's own cursor when not given. */
		cursor?: string | null;
		unit?: string;
		priority?: number;
		/** What else the entries were chosen by (a search, a boot): another one is another list. */
		filterKey?: string;
		/** Id of the live switch, unique on the page. */
		id: string;
		logClass?: string;
	} = $props();

	const log = new LiveLog<LogRow>(JOURNAL_MAX_CLIENT_LINES);
	let lastCursor: string | null = null;

	// A new filter replaces the list and stops the live stream. A reload of the page's data for
	// something else leaves a followed journal as it is: it goes on from its own last entry.
	$effect(() => {
		const list = entries;
		const c = cursor ?? list.at(-1)?.cursor ?? null;
		const key = `${unit ?? ''}|${priority ?? ''}|${filterKey}`;
		untrack(() => {
			const taken = log.load(
				key,
				list.map((e) => toLogRow(e, log.nextId()))
			);
			if (taken) lastCursor = c;
		});
	});

	$effect(() => {
		const u = untrack(() => unit);
		const p = untrack(() => priority);
		return log.follow<JournalEntry>(
			() => {
				const q = new SvelteURLSearchParams();
				if (u) q.set('unit', u);
				if (p !== undefined) q.set('priority', String(p));
				if (lastCursor) q.set('cursor', lastCursor);
				return `/api/journal/stream?${q.toString()}`;
			},
			'entry',
			(entry) => {
				lastCursor = entry.cursor;
				return toLogRow(entry, log.nextId());
			},
			// it goes on after the last entry that came
			{ replays: false }
		);
	});
</script>

<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
	<LiveLogSwitch {id} bind:live={log.live} connected={log.connected} />
	<Muted as="span" data-testid="journal-count">
		{m.journal_count({ count: log.rows.length })}
	</Muted>
</div>
<FormError message={log.problem} />
{#if log.rows.length === 0 && !log.live}
	<EmptyState title={m.journal_empty_title()} description={m.journal_empty_description()} />
{:else}
	<LogView rows={log.rows} follow label={m.journal_list_label()} class={logClass} />
{/if}
