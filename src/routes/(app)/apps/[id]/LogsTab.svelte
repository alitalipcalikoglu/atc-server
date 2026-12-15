<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import type { ActionOutcome } from '#lib/services.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';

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
	let lines = $state.raw<Line[]>([]);
	let stream = $state<Stream>('out');
	let live = $state(false);
	const sse = createSseClient();

	// a new server result (first load, after clearing) replaces the lines and stops the live stream
	$effect(() => {
		const l = logs;
		untrack(() => {
			lines = [
				...(l?.out ?? []).map((text) => ({ id: counter++, stream: 'out' as const, text })),
				...(l?.err ?? []).map((text) => ({ id: counter++, stream: 'err' as const, text }))
			];
			live = false;
		});
	});

	$effect(() => {
		if (!live) return;
		return sse.start(() => `/api/apps/${appId}/logs/stream`, {
			events: {
				log: (data) => {
					try {
						const l = JSON.parse(data) as { stream: string; line: string };
						const next = [
							...lines,
							{
								id: counter++,
								stream: l.stream === 'err' ? ('err' as const) : ('out' as const),
								text: l.line
							}
						];
						lines = next.length > MAX_LINES * 2 ? next.slice(next.length - MAX_LINES * 2) : next;
					} catch {
						// a malformed frame is skipped
					}
				}
			}
		});
	});

	const rows = $derived<LogRow[]>(
		lines
			.filter((l) => l.stream === stream)
			.map((l) => ({ id: l.id, text: l.text, tone: l.stream === 'err' ? 'err' : null }))
	);
	const options = [
		{ value: 'out' as const, label: m.apps_logs_out() },
		{ value: 'err' as const, label: m.apps_logs_err() }
	];
	const act = (name: string): string => actionUrl(page.url.search, name);
</script>

<Card.Root>
	<ListHeader title={m.apps_logs_title()} description={m.apps_logs_desc({ lines: 200 })}>
		<RefreshButton scope="app" />
		<ConfirmForm
			action={act('flush')}
			iconComponent={EraserIcon}
			label={m.apps_logs_flush()}
			title={m.apps_logs_flush_title({ name: appName })}
			description={m.apps_logs_flush_desc()}
			confirmLabel={m.apps_logs_flush_submit()}
			onresult={(r: ActionOutcome) => {
				if (r.type === 'success' && r.data?.ok)
					toast.success(m.apps_logs_flushed({ name: appName }));
				else if (r.type === 'success' && typeof r.data?.error === 'string')
					toast.error(r.data.error);
			}}
		/>
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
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
			<div class="flex min-h-9 items-center gap-2">
				<Switch id="app-logs-live" bind:checked={live} />
				<Label for="app-logs-live">{m.journal_live()}</Label>
				{#if live}
					<StatusBadge
						tone={sse.connected ? 'ok' : 'warn'}
						text={sse.connected ? m.journal_live_connected() : m.journal_live_reconnecting()}
					/>
				{/if}
			</div>
		</div>
		<span class="text-sm text-muted-foreground" data-testid="logs-count">
			{m.journal_count({ count: rows.length })}
		</span>
		{#if rows.length === 0 && !live}
			<EmptyState title={m.apps_logs_empty_title()} description={m.apps_logs_empty_desc()} />
		{:else}
			<LogView {rows} follow label={m.apps_logs_label()} class="h-[60vh] min-h-64" />
		{/if}
	</Card.Content>
</Card.Root>
