<script lang="ts">
	// A container's log with the live switch and the clear button: the container page's Logs tab
	// and the Docker list's log dialog. Without loaded lines (`logs` undefined) it starts live: the
	// stream replays the recent tail first. Clearing posts to the container page.
	import LogCard from '#lib/components/app/LogCard.svelte';
	import { LiveLog, LOG_LINES } from '#lib/live-log.svelte.js';
	import { untrack } from 'svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';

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

	const log = new LiveLog<LogRow>(LOG_LINES);
	const toRow = (l: { stream: string; line: string }): LogRow => ({
		id: log.nextId(),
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

	$effect(() => log.follow(() => `/api/docker/${id}/logs/stream`, 'log', toRow, { replays: true }));
</script>

{#snippet clear()}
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

<LogCard
	id={`docker-logs-live-${id}`}
	title={m.docker_logs_title()}
	description={m.docker_logs_desc({ lines: 200 })}
	label={m.docker_logs_label()}
	scope="container"
	{log}
	rows={log.rows}
	unread={logs === null ? m.docker_logs_failed() : undefined}
	empty={{ title: m.docker_logs_empty_title(), description: m.docker_logs_empty_desc() }}
	{clear}
/>
