<script lang="ts">
	// One background job: its state, its live output and the button that stops it. Used by the dialog
	// of a job that was just started and by the window with all jobs.
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import { jobFailed, jobState } from '#lib/jobs.js';
	import { jobsTray } from '#lib/jobs-tray.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';

	const MAX_LINES = 2000;
	type JobEnd = { status: 'ok' | 'failed'; error: string | null };

	let {
		jobId,
		onend,
		logClass = DIALOG_LOG_CLASS
	}: {
		jobId: string;
		/** Called once when the job ends while it is shown; not for one that had ended before. */
		onend?: (ok: boolean) => void;
		/** Height of the output pane. */
		logClass?: string;
	} = $props();

	let lines = $state.raw<LogRow[]>([]);
	let end = $state<JobEnd | null>(null);
	let stopping = $state(false);
	let counter = 0;
	const sse = createSseClient();
	const stoppable = $derived(
		end === null && jobsTray.jobs.some((j) => j.id === jobId && j.cancellable)
	);
	const badge = $derived(
		stopping && end === null
			? { tone: 'warn' as const, text: m.job_stopping() }
			: jobState(end ?? { status: 'running', error: null })
	);

	// a caller may read the id from a list that is fetched again and again: only a new id counts
	const current = $derived(jobId);
	$effect(() => {
		const id = current;
		untrack(() => {
			end = null;
			lines = [];
			stopping = false;
		});
		// the tray shows the new job at once and its final state when it ends
		void jobsTray.refresh();
		return sse.start(() => `/api/jobs/${id}/stream`, {
			// the server replays every retained line on (re)connect
			onopen: () => (lines = []),
			events: {
				line: (data) => {
					const next = [...lines, { id: counter++, text: JSON.parse(data) as string }];
					lines = next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
				},
				end: (data, close) => {
					const known = jobsTray.jobs.find((j) => j.id === id)?.status;
					end = JSON.parse(data) as JobEnd;
					onend?.(end.status === 'ok');
					close();
					// looking at an old job changes nothing on the page
					if (known === undefined || known === 'running') void invalidateAll();
					void jobsTray.refresh();
				}
			}
		});
	});

	async function stop(): Promise<void> {
		stopping = true;
		if (!(await jobsTray.cancel(jobId))) {
			stopping = false;
			toast.error(m.job_stop_failed());
		}
	}
</script>

<div class="grid min-w-0 gap-4">
	<div class="flex min-h-9 flex-wrap items-center justify-between gap-2">
		<StatusBadge {...badge} />
		{#if stoppable && !stopping}
			<ConfirmButton
				label={m.job_stop()}
				title={m.job_stop_title()}
				description={m.job_stop_desc()}
				confirmLabel={m.job_stop_confirm()}
				onconfirm={stop}
			/>
		{/if}
	</div>
	{#if end && jobFailed(end)}
		<FormError message={m.job_error({ error: end.error ?? '' })} />
	{/if}
	{#if lines.length === 0 && end === null}
		<p class="text-sm text-muted-foreground">{m.job_waiting()}</p>
	{/if}
	<LogView rows={lines} follow label={m.job_log()} class={logClass} />
</div>
