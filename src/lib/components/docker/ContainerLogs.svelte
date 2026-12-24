<script lang="ts">
	// A container's log with the live switch and the clear button: the container page's Logs tab
	// and the Docker list's log dialog. Without loaded lines (`logs` undefined) it starts live: the
	// stream replays the recent tail first. Clearing posts to the container page.
	import { untrack } from 'svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import { LiveLines } from '#lib/live-lines.svelte.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import LiveLogSwitch from '#lib/components/app/LiveLogSwitch.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	/** The browser keeps this many lines; older ones scroll away. */
	const MAX_LINES = 2000;

	let {
		id,
		name,
		logs
	}: {
		id: string;
		name: string;
		/** Lines loaded with the page; null when they could not be read, undefined to start live. */
		logs?: { stream: 'out' | 'err'; line: string }[] | null;
	} = $props();

	let counter = 0;
	const log = new LiveLines<LogRow>(MAX_LINES);
	const sse = createSseClient();
	const toRow = (l: { stream: string; line: string }): LogRow => ({
		id: counter++,
		text: l.line,
		tone: l.stream === 'err' ? 'err' : null
	});

	// The lines loaded with the page: the first load, another container, the log after it was
	// cleared. A reload of the page's data for something else leaves a followed log as it is.
	$effect(() => {
		const l = logs;
		const key = id;
		// only what was loaded starts this, never the switch it sets
		untrack(() => log.load(key, l === undefined ? [] : l && l.map(toRow), l === undefined));
	});

	$effect(() => {
		if (!log.live) return;
		return sse.start(() => `/api/docker/${id}/logs/stream`, {
			// the stream replays the recent tail on every (re)connect
			onopen: () => log.renew(),
			events: {
				log: (data) => {
					try {
						log.add(toRow(JSON.parse(data) as { stream: string; line: string }));
					} catch {
						// a malformed frame is skipped
					}
				}
			}
		});
	});
</script>

<SectionCard
	title={m.docker_logs_title()}
	description={m.docker_logs_desc({ lines: 200 })}
	layout="stack"
>
	{#snippet tools()}
		<RefreshButton scope="container" />
		<ConfirmForm
			action={routeAction(`/docker/${id}`, 'logsClear')}
			fields={{ id }}
			iconComponent={EraserIcon}
			label={m.docker_logs_clear()}
			title={m.docker_logs_clear_title({ name })}
			description={m.docker_logs_clear_desc()}
			confirmLabel={m.docker_logs_clear_confirm()}
			done={(data: Record<string, unknown>) =>
				m.docker_logs_cleared({ size: formatBytes(Number(data.freedBytes ?? 0)) })}
		/>
	{/snippet}

	{#if logs === null}
		<FormError message={m.docker_logs_failed()} />
	{/if}
	<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
		<Muted as="span" data-testid="logs-count">
			{m.journal_count({ count: log.rows.length })}
		</Muted>
		<LiveLogSwitch id={`docker-logs-live-${id}`} bind:live={log.live} connected={sse.connected} />
	</div>
	{#if log.rows.length === 0 && !log.live}
		<EmptyState title={m.docker_logs_empty_title()} description={m.docker_logs_empty_desc()} />
	{:else}
		<LogView rows={log.rows} follow label={m.docker_logs_label()} class="h-[60vh] min-h-64" />
	{/if}
</SectionCard>
