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
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ActionOutcome } from '#lib/services.js';
	import type { LogRow } from '#lib/services.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';

	/** The browser keeps this many lines; older ones scroll away. */
	const MAX_LINES = 2000;

	let {
		id,
		name,
		logs
	}: { id: string; name: string; logs: { stream: 'out' | 'err'; line: string }[] | null } =
		$props();

	let counter = 0;
	let rows = $state.raw<LogRow[]>([]);
	let live = $state(false);
	const sse = createSseClient();

	const toRow = (l: { stream: string; line: string }): LogRow => ({
		id: counter++,
		text: l.line,
		tone: l.stream === 'err' ? 'err' : null
	});

	// a new server result replaces the lines and stops the live stream
	$effect(() => {
		const l = logs;
		untrack(() => {
			rows = (l ?? []).map(toRow);
			live = false;
		});
	});

	$effect(() => {
		if (!live) return;
		return sse.start(() => `/api/docker/${id}/logs/stream`, {
			// the stream replays the recent tail on every (re)connect
			onopen: () => (rows = []),
			events: {
				log: (data) => {
					try {
						const next = [...rows, toRow(JSON.parse(data) as { stream: string; line: string })];
						rows = next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
					} catch {
						// a malformed frame is skipped
					}
				}
			}
		});
	});
</script>

<Card.Root>
	<ListHeader title={m.docker_logs_title()} description={m.docker_logs_desc({ lines: 200 })}>
		<RefreshButton scope="container" />
		<ConfirmForm
			action={actionUrl(page.url.search, 'logsClear')}
			fields={{ id }}
			iconComponent={EraserIcon}
			label={m.docker_logs_clear()}
			title={m.docker_logs_clear_title({ name })}
			description={m.docker_logs_clear_desc()}
			confirmLabel={m.docker_logs_clear_confirm()}
			onresult={(r: ActionOutcome) => {
				if (r.type === 'success' && r.data?.ok)
					toast.success(
						m.docker_logs_cleared({ size: formatBytes(Number(r.data.freedBytes ?? 0)) })
					);
				else if (r.type === 'success' && typeof r.data?.error === 'string')
					toast.error(r.data.error);
			}}
		/>
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		{#if logs === null}
			<FormError message={m.docker_logs_failed()} />
		{/if}
		<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
			<span class="text-sm text-muted-foreground" data-testid="logs-count">
				{m.journal_count({ count: rows.length })}
			</span>
			<div class="flex min-h-9 items-center gap-2">
				<Switch id="docker-logs-live" bind:checked={live} />
				<Label for="docker-logs-live">{m.journal_live()}</Label>
				{#if live}
					<StatusBadge
						tone={sse.connected ? 'ok' : 'warn'}
						text={sse.connected ? m.journal_live_connected() : m.journal_live_reconnecting()}
					/>
				{/if}
			</div>
		</div>
		{#if rows.length === 0 && !live}
			<EmptyState title={m.docker_logs_empty_title()} description={m.docker_logs_empty_desc()} />
		{:else}
			<LogView {rows} follow label={m.docker_logs_label()} class="h-[60vh] min-h-64" />
		{/if}
	</Card.Content>
</Card.Root>
