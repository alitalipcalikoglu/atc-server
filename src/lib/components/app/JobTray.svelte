<script lang="ts">
	import { onMount } from 'svelte';
	import ListChecksIcon from '@lucide/svelte/icons/list-checks';
	import Loader2Icon from '@lucide/svelte/icons/loader-2';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDateTime } from '#lib/format.js';
	import { jobLabel, sortJobs, type JobSummary } from '#lib/jobs.js';
	import { jobsTray } from '#lib/jobs-tray.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	// Bottom-right indicator for background jobs ("this dialog can be closed"): a spinner while
	// something runs, a red dot after a failure; the popover lists every job with its state and
	// opens the usual job dialog for the log.
	const POLL_MS = 4000;
	let open = $state(false);
	let logId = $state<string | null>(null);
	let logTitle = $state('');

	const jobs = $derived(sortJobs(jobsTray.jobs));
	const running = $derived(jobsTray.running);
	const failed = $derived(jobs.some((j) => j.status === 'failed'));

	onMount(() => void jobsTray.refresh());
	$effect(() => {
		if (running === 0 && !open) return;
		const t = setInterval(() => void jobsTray.refresh(), POLL_MS);
		return () => clearInterval(t);
	});

	const tone = (j: JobSummary) =>
		j.status === 'running' ? 'info' : j.status === 'ok' ? 'ok' : 'err';
	const text = (j: JobSummary) =>
		j.status === 'running' ? m.job_running() : j.status === 'ok' ? m.job_ok() : m.job_failed();
	const label = $derived(
		running > 0 ? m.jobs_tray_running({ count: running }) : m.jobs_tray_label()
	);
	function showLog(j: JobSummary): void {
		logTitle = jobLabel(j.kind);
		logId = j.id;
		open = false;
	}

	type JobItem = (typeof jobs)[number];
</script>

{#snippet job(j: JobItem)}
	<div class="truncate text-sm font-medium">{jobLabel(j.kind)}</div>
	<div class="text-xs text-muted-foreground">{formatDateTime(j.startedAt)}</div>
	{#if j.error}
		<div class="truncate text-xs text-destructive" title={j.error}>{j.error}</div>
	{/if}
{/snippet}

{#snippet state(j: JobItem)}
	<StatusBadge tone={tone(j)} text={text(j)} />
{/snippet}

{#if jobs.length > 0}
	<div class="fixed right-4 bottom-4 z-40" data-testid="job-tray" data-running={running}>
		<Popover.Root bind:open>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant={running > 0 ? 'default' : 'secondary'}
						size="icon"
						class="tap relative size-11 rounded-full shadow-lg"
						aria-label={label}
						title={label}
					>
						{#if running > 0}
							<Loader2Icon class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
						{:else}
							<ListChecksIcon aria-hidden="true" />
						{/if}
						{#if failed && running === 0}
							<span
								class="absolute -top-0.5 -right-0.5 size-3 rounded-full bg-destructive ring-2 ring-background"
							></span>
						{/if}
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content align="end" class="w-[min(24rem,calc(100vw-2rem))] p-0">
				<Popover.Header class="px-4 pt-4">
					<Popover.Title>{m.jobs_tray_title()}</Popover.Title>
					<Popover.Description>{m.jobs_tray_desc()}</Popover.Description>
				</Popover.Header>
				<div class="max-h-80 overflow-y-auto px-2 pb-2">
					<RecordTable
						headless
						label={m.jobs_tray_title()}
						items={jobs}
						rowKey={(j: JobItem) => j.id}
						row={() => ({ 'data-testid': 'job-row' })}
						columns={[
							{ label: m.jobs_tray_title(), main: true, cell: job },
							{ label: m.apps_col_status(), cell: state }
						]}
					>
						{#snippet actions(j: JobItem)}
							<Button variant="ghost" size="sm" class="tap" onclick={() => showLog(j)}>
								{m.jobs_tray_log()}
							</Button>
						{/snippet}
					</RecordTable>
				</div>
			</Popover.Content>
		</Popover.Root>
	</div>
{/if}

<JobDialog bind:jobId={logId} title={logTitle} />
