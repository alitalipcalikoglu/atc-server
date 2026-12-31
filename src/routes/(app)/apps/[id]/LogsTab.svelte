<script lang="ts">
	import LogCard from '#lib/components/app/LogCard.svelte';
	import { LiveLog, LOG_LINES } from '#lib/live-log.svelte.js';
	import { untrack } from 'svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';

	type Stream = 'out' | 'err';
	type Line = { id: number; stream: Stream; text: string };

	let {
		appId,
		appName,
		logs
	}: { appId: string; appName: string; logs: { out: string[]; err: string[] } | null } = $props();

	// (as many of each stream)
	const log = new LiveLog<Line>(LOG_LINES * 2);
	let stream = $state<Stream>('out');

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
					...l.out.map((text) => ({ id: log.nextId(), stream: 'out' as const, text })),
					...l.err.map((text) => ({ id: log.nextId(), stream: 'err' as const, text }))
				]
			)
		);
	});

	$effect(() =>
		log.follow<{ stream: string; line: string }>(
			() => `/api/apps/${appId}/logs/stream`,
			'log',
			(l) => ({ id: log.nextId(), stream: l.stream === 'err' ? 'err' : 'out', text: l.line }),
			{ replays: true }
		)
	);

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

{#snippet clear()}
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
{#snippet filter()}
	<SegmentedControl
		value={stream}
		{options}
		label={m.apps_logs_stream()}
		onchange={(v: Stream) => (stream = v)}
	/>
{/snippet}

<LogCard
	id="app-logs-live"
	title={m.apps_logs_title()}
	description={m.apps_logs_desc({ lines: 200 })}
	label={m.apps_logs_label()}
	scope="app"
	{log}
	{rows}
	unread={logs === null ? m.apps_logs_failed() : undefined}
	empty={{ title: m.apps_logs_empty_title(), description: m.apps_logs_empty_desc() }}
	{clear}
	{filter}
/>
