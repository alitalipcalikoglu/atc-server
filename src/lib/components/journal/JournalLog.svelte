<script lang="ts">
	// The journal lines with the "live" switch: a server result fills it, the switch follows new
	// lines over SSE from the last one. Services › Journal and the service page show this one part.
	import { untrack } from 'svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import LiveLogSwitch from '#lib/components/app/LiveLogSwitch.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { toLogRow } from '#lib/journal.js';
	import * as m from '#lib/paraglide/messages.js';
	import { JOURNAL_MAX_CLIENT_LINES, type LogRow } from '#lib/services.js';
	import type { JournalEntry } from '#lib/shared/agent/ops.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';

	let {
		entries,
		cursor = null,
		unit,
		priority,
		id,
		logClass = 'h-[60vh] min-h-64'
	}: {
		entries: readonly JournalEntry[];
		/** Where the live stream goes on; the last entry's own cursor when not given. */
		cursor?: string | null;
		unit?: string;
		priority?: number;
		/** Id of the live switch, unique on the page. */
		id: string;
		logClass?: string;
	} = $props();

	let counter = 0;
	let rows = $state.raw<LogRow[]>([]);
	let lastCursor: string | null = null;
	let live = $state(false);
	const sse = createSseClient();

	// a new server result (new filter or reload) replaces the list and stops the live stream
	$effect(() => {
		const list = entries;
		const c = cursor ?? list.at(-1)?.cursor ?? null;
		untrack(() => {
			rows = list.map((e) => toLogRow(e, counter++));
			lastCursor = c;
			live = false;
		});
	});

	$effect(() => {
		if (!live) return;
		const u = untrack(() => unit);
		const p = untrack(() => priority);
		return sse.start(
			() => {
				const q = new SvelteURLSearchParams();
				if (u) q.set('unit', u);
				if (p !== undefined) q.set('priority', String(p));
				if (lastCursor) q.set('cursor', lastCursor);
				return `/api/journal/stream?${q.toString()}`;
			},
			{
				events: {
					entry: (data) => {
						try {
							const entry = JSON.parse(data) as JournalEntry;
							lastCursor = entry.cursor;
							const next = [...rows, toLogRow(entry, counter++)];
							rows =
								next.length > JOURNAL_MAX_CLIENT_LINES
									? next.slice(next.length - JOURNAL_MAX_CLIENT_LINES)
									: next;
						} catch {
							// a malformed frame is skipped
						}
					}
				}
			}
		);
	});
</script>

<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
	<LiveLogSwitch {id} bind:live connected={sse.connected} />
	<Muted as="span" data-testid="journal-count">
		{m.journal_count({ count: rows.length })}
	</Muted>
</div>
{#if rows.length === 0 && !live}
	<EmptyState title={m.journal_empty_title()} description={m.journal_empty_description()} />
{:else}
	<LogView {rows} follow label={m.journal_list_label()} class={logClass} />
{/if}
