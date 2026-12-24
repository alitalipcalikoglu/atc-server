<script lang="ts">
	import { untrack } from 'svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import { LiveLines } from '#lib/live-lines.svelte.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import LiveLogSwitch from '#lib/components/app/LiveLogSwitch.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	/** The browser keeps this many lines per stream; older ones scroll away. */
	const MAX_LINES = 2000;
	type Stream = 'out' | 'err';
	type Line = { id: number; stream: Stream; text: string };

	let {
		appId,
		appName,
		logs
	}: { appId: string; appName: string; logs: { out: string[]; err: string[] } | null } = $props();

	let counter = 0;
	const log = new LiveLines<Line>(MAX_LINES * 2);
	let stream = $state<Stream>('out');
	const sse = createSseClient();

	// The lines loaded with the page: the first load, another app, the log after it was cleared. A
	// reload of the page's data for something else leaves a log that is followed as it is.
	$effect(() => {
		const l = logs;
		const key = appId;
		// only what was loaded starts this, never the switch it sets
		untrack(() =>
			log.load(
				key,
				l && [
					...l.out.map((text) => ({ id: counter++, stream: 'out' as const, text })),
					...l.err.map((text) => ({ id: counter++, stream: 'err' as const, text }))
				]
			)
		);
	});

	$effect(() => {
		if (!log.live) return;
		return sse.start(() => `/api/apps/${appId}/logs/stream`, {
			// the stream sends the recent lines again on every (re)connect: nothing written while
			// the connection was away is missing, and nothing is shown twice
			onopen: () => log.renew(),
			events: {
				log: (data) => {
					try {
						const l = JSON.parse(data) as { stream: string; line: string };
						log.add({
							id: counter++,
							stream: l.stream === 'err' ? ('err' as const) : ('out' as const),
							text: l.line
						});
					} catch {
						// a malformed frame is skipped
					}
				}
			}
		});
	});

	const rows = $derived<LogRow[]>(
		log.rows
			.filter((l) => l.stream === stream)
			.map((l) => ({ id: l.id, text: l.text, tone: l.stream === 'err' ? 'err' : null }))
	);
	const options = [
		{ value: 'out' as const, label: m.apps_logs_out() },
		{ value: 'err' as const, label: m.apps_logs_err() }
	];
</script>

<SectionCard
	title={m.apps_logs_title()}
	description={m.apps_logs_desc({ lines: 200 })}
	layout="stack"
>
	{#snippet tools()}
		<RefreshButton scope="app" />
		<ConfirmForm
			action={act('flush')}
			iconComponent={EraserIcon}
			label={m.apps_logs_flush()}
			title={m.apps_logs_flush_title({ name: appName })}
			description={m.apps_logs_flush_desc()}
			confirmLabel={m.apps_logs_flush_submit()}
			done={() => m.apps_logs_flushed({ name: appName })}
		/>
	{/snippet}

	{#if logs === null}
		<FormError message={m.apps_logs_failed()} />
	{/if}
	<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
		<SegmentedControl
			value={stream}
			{options}
			label={m.apps_logs_stream()}
			onchange={(v: Stream) => (stream = v)}
		/>
		<LiveLogSwitch id="app-logs-live" bind:live={log.live} connected={sse.connected} />
	</div>
	<Muted as="span" data-testid="logs-count">
		{m.journal_count({ count: rows.length })}
	</Muted>
	{#if rows.length === 0 && !log.live}
		<EmptyState title={m.apps_logs_empty_title()} description={m.apps_logs_empty_desc()} />
	{:else}
		<LogView {rows} follow label={m.apps_logs_label()} class="h-[60vh] min-h-64" />
	{/if}
</SectionCard>
