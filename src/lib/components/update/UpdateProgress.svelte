<script lang="ts">
	// Progress of one panel update run: status, phase, outcome and the live log. Polls the run every
	// UPDATE_POLL_MS; while the panel restarts the request fails, which is shown as "restarting" and
	// the polling goes on until the new panel answers. Shown in the update window and in the job tray.
	import { invalidateAll } from '$app/navigation';
	import { laterVisible } from '#lib/visible.js';
	import { untrack, type Snippet } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { phaseLabel, runStatusLabels, runStatusTones } from '#lib/update-labels.js';
	import {
		formatVersion,
		isFinished,
		keptPrevious,
		pollOutcome,
		releaseVersion,
		restartIsLate,
		UPDATE_POLL_MS,
		type UpdateRunView
	} from '#lib/updates.js';
	import { HEALTH_TIMEOUT_MS } from '#lib/restart-wait.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		updateId,
		onfinish,
		logClass = DIALOG_LOG_CLASS,
		actions
	}: {
		updateId: string;
		/** Called once when the run reached a final state. */
		onfinish?: () => void;
		logClass?: string;
		/** The window's own buttons, in one row with "reload" once the update is done. */
		actions?: Snippet;
	} = $props();

	const LOOK = 'sudo journalctl -u atc-panel -n 50';
	let run = $state<UpdateRunView | null>(null);
	let restarting = $state(false);
	/** It has not come back for so long that somebody has to look at the server. */
	let late = $state(false);

	$effect(() => {
		const id = updateId;
		untrack(() => {
			run = null;
			restarting = false;
			late = false;
		});
		let stopped = false;
		let since: number | null = null;
		let cancel: (() => void) | undefined;
		const poll = async (): Promise<void> => {
			let outcome: ReturnType<typeof pollOutcome>;
			try {
				const res = await fetch(`/api/updates/${id}`, {
					cache: 'no-store',
					// Caddy holds a request while the panel starts again: it is said before that
					signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
				});
				outcome = pollOutcome(res.status, res.ok ? await res.json() : null);
			} catch {
				outcome = { kind: 'restarting' };
			}
			if (stopped) return;
			// the session ended: the page's own data is asked for once, which leads to the sign-in
			if (outcome.kind === 'refused') {
				void invalidateAll();
				return;
			}
			if (outcome.kind === 'restarting') {
				restarting = true;
				since ??= Date.now();
				late = restartIsLate(since);
			} else {
				restarting = late = false;
				since = null;
				run = outcome.run;
				if (isFinished(outcome.run.status)) {
					onfinish?.();
					return;
				}
			}
			// not from a tab nobody looks at: the next question waits until it shows again
			cancel = laterVisible(() => void poll(), UPDATE_POLL_MS);
		};
		void poll();
		return () => {
			stopped = true;
			cancel?.();
		};
	});

	const rows = $derived((run?.log ?? []).map((text, id) => ({ id, text })));
	const status = $derived(run?.status ?? 'running');
	const finished = $derived(isFinished(status));
	const newVersion = $derived(
		formatVersion(run?.release ? releaseVersion(run.release) : (run?.version ?? ''))
	);
</script>

<div class="grid min-w-0 gap-4">
	<div class="flex flex-wrap items-center gap-2">
		<StatusBadge tone={runStatusTones[status]} text={runStatusLabels[status]()} />
		{#if run?.phase && !finished}
			<Muted as="span" data-testid="update-phase">
				{m.selfupdate_phase({ phase: phaseLabel(run.phase) })}
			</Muted>
		{/if}
	</div>
	{#if restarting && !finished}
		<p class="text-sm" role="status" data-testid="update-restarting">
			{m.selfupdate_restarting()}
		</p>
		{#if late}
			<Notice tone="warn" title={m.selfupdate_late_title()} testid="update-late">
				{m.selfupdate_late_desc()}
				<code class="mt-1 block wrap-anywhere">{LOOK}</code>
			</Notice>
		{/if}
	{/if}
	{#if status === 'done'}
		<Notice tone="ok" title={m.selfupdate_done_title()} testid="update-done">
			{m.selfupdate_done_version({ version: newVersion })}
		</Notice>
	{:else if keptPrevious(status)}
		<div data-testid="update-failed">
			<FormError
				title={m.selfupdate_failed_title()}
				message={`${run?.error ?? ''} ${m.selfupdate_failed_live()}`.trim()}
			/>
		</div>
	{/if}
	{#if rows.length === 0}
		<Muted>{m.selfupdate_log_waiting()}</Muted>
	{:else}
		<LogView {rows} follow label={m.selfupdate_log()} class={logClass} />
	{/if}
	{#if actions || status === 'done'}
		<div class="flex flex-wrap justify-end gap-2" data-testid="update-actions">
			{@render actions?.()}
			{#if status === 'done'}
				<Button class="tap" onclick={() => location.reload()}>{m.selfupdate_reload()}</Button>
			{/if}
		</div>
	{/if}
</div>
