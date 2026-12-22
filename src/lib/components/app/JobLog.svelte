<script lang="ts">
	// One background job: its state, its live output and the button that stops it. Used by the dialog
	// of a job that was just started and by the window with all jobs.
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import DeployDiagnosis from '#lib/components/app/DeployDiagnosis.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import { JOB_INTERRUPTED, jobFailed, jobState } from '#lib/jobs.js';
	import Notice from '#lib/components/app/Notice.svelte';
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
	/** The rows belong to the job or connection before; the first line of the new one replaces them. */
	let stale = false;
	let waiting = $state(false);
	/** Output comes within a moment; only a later one is worth saying that it is awaited. */
	const PATIENCE_MS = 400;
	function fresh(): LogRow[] {
		const kept = stale ? [] : lines;
		stale = false;
		return kept;
	}
	const sse = createSseClient();
	const listed = $derived(jobsTray.jobs.find((j) => j.id === jobId));
	// an ended job shows its state at once, not "running" until the stream says so
	const job = $derived(
		end ??
			(listed && listed.status !== 'running' ? listed : { status: 'running' as const, error: null })
	);
	const stoppable = $derived(job.status === 'running' && listed?.cancellable === true);
	const badge = $derived(
		stopping && job.status === 'running'
			? { tone: 'warn' as const, text: m.job_stopping() }
			: jobState(job)
	);

	// a caller may read the id from a list that is fetched again and again: only a new id counts
	const current = $derived(jobId);
	$effect(() => {
		const id = current;
		untrack(() => {
			end = null;
			stale = true;
			waiting = false;
			stopping = false;
		});
		const patience = setTimeout(() => {
			lines = fresh();
			waiting = true;
		}, PATIENCE_MS);
		// the tray shows the new job at once and its final state when it ends
		void jobsTray.refresh();
		const close = sse.start(() => `/api/jobs/${id}/stream`, {
			// the server replays every retained line on (re)connect
			onopen: () => (stale = true),
			events: {
				line: (data) => {
					const next = [...fresh(), { id: counter++, text: JSON.parse(data) as string }];
					lines = next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
				},
				end: (data, close) => {
					lines = fresh();
					end = JSON.parse(data) as JobEnd;
					onend?.(end.status === 'ok');
					close();
					// the tray sees the end and has the page load again
					void jobsTray.refresh();
				}
			}
		});
		return () => {
			clearTimeout(patience);
			close();
		};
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
	{#if jobFailed(job)}
		<FormError message={m.job_error({ error: job.error ?? '' })} />
		<DeployDiagnosis log={lines.map((l) => l.text).join('\n')} error={job.error} />
	{:else if job.status === 'failed' && job.error === JOB_INTERRUPTED}
		<Notice tone="warn" title={m.job_interrupted_desc()} testid="job-interrupted" />
	{/if}
	<LogView
		rows={lines}
		follow
		label={m.job_log()}
		empty={waiting && job.status === 'running' ? m.job_waiting() : undefined}
		class={logClass}
	/>
</div>
