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
	import { JOB_INTERRUPTED, MAIL_TEST_KIND, jobFailed, jobState } from '#lib/jobs.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import { jobsTray } from '#lib/jobs-tray.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import { live } from '#lib/live.svelte.js';
	import { LiveLines } from '#lib/live-lines.svelte.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';

	const MAX_LINES = 2000;
	type JobEnd = {
		status: 'ok' | 'failed';
		error: string | null;
		notReady: string[];
		result?: unknown;
	};

	let {
		jobId,
		onend,
		logClass = DIALOG_LOG_CLASS
	}: {
		jobId: string;
		/** Called once when the job ends while it is shown; not for one that had ended before. */
		onend?: (ok: boolean, result: unknown) => void;
		/** Height of the output pane. */
		logClass?: string;
	} = $props();

	// the lines of the job or connection before stay until the first line of the new one
	const log = new LiveLines<LogRow>(MAX_LINES);
	let end = $state<JobEnd | null>(null);
	let stopping = $state(false);
	let counter = 0;
	let waiting = $state(false);
	/** Output comes within a moment; only a later one is worth saying that it is awaited. */
	const PATIENCE_MS = 400;
	const sse = createSseClient();
	const listed = $derived(jobsTray.jobs.find((j) => j.id === jobId));
	// an ended job shows its state at once, not "running" until the stream says so
	const job = $derived(
		end ??
			(listed && listed.status !== 'running'
				? listed
				: { status: 'running' as const, error: null, notReady: [] })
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
			log.live = true;
			log.renew();
			waiting = false;
			stopping = false;
		});
		const patience = setTimeout(() => {
			log.flush();
			waiting = true;
		}, PATIENCE_MS);
		// the tray shows the new job at once and its final state when it ends
		void jobsTray.refresh();
		const close = sse.start(() => `/api/jobs/${id}/stream`, {
			// the server replays every retained line on (re)connect
			onopen: () => log.renew(),
			events: {
				line: (data) => log.add({ id: counter++, text: JSON.parse(data) as string }),
				end: (data, close) => {
					log.flush();
					end = JSON.parse(data) as JobEnd;
					onend?.(end.status === 'ok', end.result);
					close();
					// the page loads its data again, once (`live.jobsEnded`); the tray shows the end
					live.jobsEnded([id]);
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
		{#if listed?.kind === MAIL_TEST_KIND}
			<!-- the first line says who writes to whom, the second what was answered -->
			<!-- loaded when a test letter was refused: every page carries this log, few need its texts -->
			{#await import('#lib/components/app/MailRefusal.svelte') then { default: MailRefusal }}
				<MailRefusal reply={log.rows[1]?.text} />
			{/await}
		{:else}
			<DeployDiagnosis log={log.rows.map((l) => l.text).join('\n')} error={job.error} />
		{/if}
	{:else if job.status === 'failed' && job.error === JOB_INTERRUPTED}
		<Notice tone="warn" title={m.job_interrupted_desc()} testid="job-interrupted" />
	{/if}
	{#if job.status === 'ok' && job.notReady.length > 0}
		<Notice
			tone="warn"
			title={m.job_not_ready_desc({ services: job.notReady.join(', ') })}
			testid="job-not-ready"
		/>
	{/if}
	<LogView
		rows={log.rows}
		follow
		label={m.job_log()}
		empty={waiting && job.status === 'running' ? m.job_waiting() : undefined}
		class={logClass}
	/>
</div>
