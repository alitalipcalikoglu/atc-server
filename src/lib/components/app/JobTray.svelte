<script lang="ts">
	import { everyVisible } from '#lib/visible.js';
	import { onMount } from 'svelte';
	import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
	import ListChecksIcon from '@lucide/svelte/icons/list-checks';
	import Loader2Icon from '@lucide/svelte/icons/loader-2';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import JobLog from '#lib/components/app/JobLog.svelte';
	import UpdateProgress from '#lib/components/update/UpdateProgress.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDateTime } from '#lib/format.js';
	import { jobFailed, jobLabel, jobState, panelUpdateRunId, sortJobs } from '#lib/jobs.js';
	import { jobsTray, trayWindow } from '#lib/jobs-tray.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';

	// Bottom-right indicator for background jobs: a spinner while something runs, a red dot after a
	// failure. It opens a large window with every job beside the live output of the chosen one; on a
	// phone the window fills the screen and shows either the list or one job.
	const POLL_MS = 4000;
	/** While the window is open and nothing runs: only what started somewhere else is missed. */
	const IDLE_POLL_MS = 15_000;

	const jobs = $derived(sortJobs(jobsTray.jobs));
	const running = $derived(jobsTray.running);
	const failed = $derived(jobs.filter(jobFailed).length);
	// the job on top when the window opened stays shown while others start or end
	const shown = $derived(
		jobs.find((j) => j.id === (trayWindow.picked ?? trayWindow.first)) ?? jobs[0]
	);
	const panelRun = $derived(shown ? panelUpdateRunId(shown.id) : null);

	onMount(() => void jobsTray.refresh());
	$effect(() => {
		if (running === 0 && !trayWindow.open) return;
		return everyVisible(() => void jobsTray.refresh(), running > 0 ? POLL_MS : IDLE_POLL_MS);
	});

	const label = $derived(
		running > 0
			? m.jobs_tray_running({ count: running })
			: failed > 0
				? m.jobs_tray_failed({ count: failed })
				: m.jobs_tray_label()
	);
	function show(): void {
		trayWindow.picked = null;
		trayWindow.first = jobs[0]?.id ?? null;
		trayWindow.open = true;
	}
</script>

{#if jobs.length > 0}
	<div class="fixed right-4 bottom-4 z-40" data-testid="job-tray" data-running={running}>
		<Button
			variant={running > 0 ? 'default' : 'secondary'}
			size="icon"
			class="tap relative size-11 rounded-full shadow-lg"
			aria-label={label}
			title={label}
			aria-haspopup="dialog"
			onclick={show}
		>
			{#if running > 0}
				<Loader2Icon class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
			{:else}
				<ListChecksIcon aria-hidden="true" />
			{/if}
			{#if failed > 0 && running === 0}
				<span
					class="absolute -top-0.5 -right-0.5 size-3 rounded-full bg-destructive ring-2 ring-background"
				></span>
			{/if}
		</Button>
	</div>
{/if}

<Dialog.Root bind:open={trayWindow.open}>
	<Dialog.Content data-testid="jobs-window" size="lg" phoneFull>
		<Dialog.Header>
			<Dialog.Title>{m.jobs_tray_title()}</Dialog.Title>
			<Dialog.Description>{m.jobs_tray_desc()}</Dialog.Description>
		</Dialog.Header>
		<div class="grid min-w-0 gap-6 md:grid-cols-[18rem_minmax(0,1fr)]">
			<ul
				class={[
					'flex min-w-0 flex-col gap-1 md:max-h-[72dvh] md:overflow-y-auto',
					trayWindow.picked !== null && 'max-md:hidden'
				]}
				aria-label={m.jobs_tray_title()}
			>
				{#each jobs as j (j.id)}
					<li>
						<Button
							variant="ghost"
							class={[
								'tap h-auto w-full min-w-0 flex-col items-start gap-1.5 px-3 py-2.5 text-left font-normal',
								shown?.id === j.id && 'md:bg-muted'
							]}
							aria-current={shown?.id === j.id ? 'true' : undefined}
							data-testid="job-row"
							onclick={() => (trayWindow.picked = j.id)}
						>
							<span class="w-full text-sm font-medium break-words whitespace-normal">
								{jobLabel(j.kind)}
							</span>
							<span class="flex w-full flex-wrap items-center justify-between gap-2">
								<Muted as="span">{formatDateTime(j.startedAt)}</Muted>
								<StatusBadge {...jobState(j)} />
							</span>
						</Button>
					</li>
				{/each}
			</ul>
			{#if shown}
				<section
					class={['flex min-w-0 flex-col gap-3', trayWindow.picked === null && 'max-md:hidden']}
					aria-label={jobLabel(shown.kind)}
					data-testid="job-detail"
				>
					<Button
						variant="secondary"
						class="tap self-start md:hidden"
						onclick={() => (trayWindow.picked = null)}
					>
						<ArrowLeftIcon />{m.jobs_tray_back()}
					</Button>
					<div>
						<h3 class="text-base font-medium break-words">{jobLabel(shown.kind)}</h3>
						<Muted>
							{shown.finishedAt
								? m.jobs_tray_span({
										start: formatDateTime(shown.startedAt),
										end: formatDateTime(shown.finishedAt)
									})
								: m.jobs_tray_since({ start: formatDateTime(shown.startedAt) })}
						</Muted>
					</div>
					{#if panelRun}
						<!-- the panel's own update: its progress, as in the update window -->
						<UpdateProgress updateId={panelRun} logClass="h-[50dvh] md:h-[54dvh]" />
					{:else}
						<JobLog
							jobId={shown.id}
							logClass="h-[58dvh] md:h-[60dvh]"
							onleave={() => (trayWindow.open = false)}
						/>
					{/if}
				</section>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
