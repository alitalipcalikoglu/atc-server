<script lang="ts">
	import { goto } from '$app/navigation';
	import { untrack } from 'svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { formatBytes } from '#lib/format.js';
	import { toLogRow } from '#lib/journal.js';
	import { reportLogClear as reportClear } from '#lib/log-clear.js';
	import * as m from '#lib/paraglide/messages.js';
	import { JOURNAL_LINE_OPTIONS, JOURNAL_MAX_CLIENT_LINES, type LogRow } from '#lib/services.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';
	import type { JournalEntry } from '#lib/shared/agent/ops.js';

	type Filter = { unit?: string; priority?: number; grep?: string; lines: number; boot: boolean };
	let {
		filter,
		entries,
		cursor,
		journalBytes
	}: {
		filter: Filter;
		entries: readonly JournalEntry[];
		cursor: string | null;
		/** Disk use of the whole journal; null when the agent could not tell. */
		journalBytes: number | null;
	} = $props();

	const priorityLabels = [
		m.journal_priority_0,
		m.journal_priority_1,
		m.journal_priority_2,
		m.journal_priority_3,
		m.journal_priority_4,
		m.journal_priority_5,
		m.journal_priority_6,
		m.journal_priority_7
	];
	const ALL = 'all';
	const lineOptions = JOURNAL_LINE_OPTIONS.map((n) => ({
		value: String(n),
		label: m.journal_lines_option({ count: n })
	}));

	// form fields start from the URL filter; the filter only changes through navigation
	let unit = $state(untrack(() => filter.unit ?? ''));
	let grep = $state(untrack(() => filter.grep ?? ''));
	let priority = $state(
		untrack(() => (filter.priority === undefined ? ALL : String(filter.priority)))
	);
	let lines = $state(untrack(() => String(filter.lines)));
	let boot = $state(untrack(() => filter.boot));

	const priorityText = $derived(
		priority === ALL ? m.journal_filter_priority_all() : priorityLabels[Number(priority)]()
	);

	function apply(event: SubmitEvent): void {
		event.preventDefault();
		const params = new SvelteURLSearchParams({ tab: 'journal', lines });
		if (unit.trim()) params.set('unit', unit.trim());
		if (priority !== ALL) params.set('priority', priority);
		if (grep.trim()) params.set('grep', grep.trim());
		if (boot) params.set('boot', '1');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${params.toString()}`, { reset: false });
	}

	// ---- rows and the live stream -------------------------------------------------------------
	let counter = 0;
	let rows = $state.raw<LogRow[]>([]);
	let lastCursor: string | null = null;
	let live = $state(false);
	const sse = createSseClient();

	// a new server result (new filter or reload) replaces the list and stops the live stream
	$effect(() => {
		const list = entries;
		const c = cursor;
		untrack(() => {
			rows = list.map((e) => toLogRow(e, counter++));
			lastCursor = c;
			live = false;
		});
	});

	$effect(() => {
		if (!live) return;
		const { unit: u, priority: p } = untrack(() => filter);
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

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.journal_title()}</h2></Card.Title>
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
			{m.journal_description()}
		</Card.Description>
		<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-start">
			<RefreshButton />
			<ConfirmForm
				action="?tab=journal&/journalClear"
				label={m.journal_clear()}
				title={m.journal_clear_title()}
				description={m.journal_clear_desc({
					size: journalBytes === null ? '?' : formatBytes(journalBytes)
				})}
				confirmLabel={m.journal_clear_confirm()}
				onresult={reportClear}
			/>
		</Card.Action>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		<form onsubmit={apply} class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
			<TextField
				id="journal-unit"
				name="unit"
				label={m.journal_filter_unit()}
				help={m.journal_filter_unit_help()}
				bind:value={unit}
			/>
			<div class="flex min-w-0 flex-col gap-1.5">
				<Label for="journal-priority">{m.journal_filter_priority()}</Label>
				<Select.Root type="single" bind:value={priority}>
					<Select.Trigger id="journal-priority" class="tap w-full">
						{priorityText}
					</Select.Trigger>
					<Select.Content>
						<Select.Item value={ALL} label={m.journal_filter_priority_all()} />
						{#each priorityLabels as label, i (i)}
							<Select.Item value={String(i)} label={label()} />
						{/each}
					</Select.Content>
				</Select.Root>
				<p class="text-sm text-muted-foreground">{m.journal_filter_priority_help()}</p>
			</div>
			<TextField id="journal-grep" name="grep" label={m.journal_filter_grep()} bind:value={grep} />
			<SelectField
				id="journal-lines"
				name="lines"
				label={m.journal_filter_lines()}
				help={m.journal_filter_lines_help()}
				options={lineOptions}
				bind:value={lines}
			/>
			<div
				class="flex min-w-0 flex-wrap items-center justify-between gap-4 sm:col-span-2 lg:col-span-4"
			>
				<div class="flex min-w-0 items-start gap-2">
					<Checkbox id="journal-boot" class="mt-0.5" bind:checked={boot} />
					<div class="min-w-0">
						<Label for="journal-boot">{m.journal_filter_boot()}</Label>
						<p class="text-sm text-muted-foreground">{m.journal_filter_boot_help()}</p>
					</div>
				</div>
				<Button type="submit" class="tap">{m.action_apply()}</Button>
			</div>
		</form>

		<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
			<div class="flex min-h-9 items-center gap-2">
				<Switch id="journal-live" bind:checked={live} />
				<Label for="journal-live">{m.journal_live()}</Label>
				{#if live}
					<StatusBadge
						tone={sse.connected ? 'ok' : 'warn'}
						text={sse.connected ? m.journal_live_connected() : m.journal_live_reconnecting()}
					/>
				{/if}
			</div>
			<span class="text-sm text-muted-foreground" data-testid="journal-count">
				{m.journal_count({ count: rows.length })}
			</span>
		</div>

		{#if rows.length === 0 && !live}
			<EmptyState title={m.journal_empty_title()} description={m.journal_empty_description()} />
		{:else}
			<LogView {rows} follow label={m.journal_list_label()} class="h-[60vh] min-h-64" />
		{/if}
	</Card.Content>
</Card.Root>
