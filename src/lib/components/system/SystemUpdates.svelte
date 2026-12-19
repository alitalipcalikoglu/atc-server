<script lang="ts">
	import type { RefreshScope } from '#lib/refresh.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { everyVisible } from '#lib/visible.js';
	// Pending package updates, the upgrade job and the reboot notice: Services › Updates and the
	// dialogs of the panel home and Server › Settings show this one part; it posts to /services.
	import { routeAction } from '#lib/action-url.js';
	import { cameBack, readHealth } from '#lib/restart-wait.js';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { Updates } from '#lib/server/system.js';
	import type { LogRow } from '#lib/services.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import CircleArrowUpIcon from '@lucide/svelte/icons/circle-arrow-up';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';

	let {
		updates,
		upgradeJobId,
		refreshScope
	}: {
		updates: Updates;
		upgradeJobId: string | null;
		/** What its "Yenile" reloads: the page's scope; all page data when not given. */
		refreshScope?: RefreshScope;
	} = $props();

	const MAX_LINES = 2000;
	type JobEnd = {
		status: 'ok' | 'failed';
		result: { upgraded?: number } | null;
		error: string | null;
	};

	const refresh = new FormSubmit({ refresh: 'always' });
	let rebooting = $state(false);
	let jobId = $state<string | null>(untrack(() => upgradeJobId));
	let jobLines = $state.raw<LogRow[]>([]);
	let jobEnd = $state<JobEnd | null>(null);
	let counter = 0;
	const sse = createSseClient();

	// a job that is already running when the page opens is picked up
	$effect(() => {
		if (upgradeJobId && !jobId) jobId = upgradeJobId;
	});

	$effect(() => {
		const id = jobId;
		if (!id) return;
		untrack(() => {
			jobEnd = null;
		});
		return sse.start(() => `/api/jobs/${id}/stream`, {
			// the server replays every retained line on (re)connect
			onopen: () => (jobLines = []),
			events: {
				line: (data) => {
					const next = [...jobLines, { id: counter++, text: JSON.parse(data) as string }];
					jobLines = next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
				},
				end: (data, close) => {
					jobEnd = JSON.parse(data) as JobEnd;
					close();
					void invalidateAll();
				}
			}
		});
	});

	const running = $derived(jobId !== null && jobEnd === null);
	const jobTone = $derived(jobEnd === null ? 'info' : jobEnd.status === 'ok' ? 'ok' : 'err');
	const jobText = $derived(
		jobEnd === null
			? m.updates_job_running()
			: jobEnd.status === 'ok'
				? m.updates_job_ok()
				: m.updates_job_failed()
	);

	function onUpgrade(data: Record<string, unknown>): void {
		refresh.error = null;
		jobId = String(data.jobId);
	}
	function onRefused(error: string, data: Record<string, unknown> | undefined): void {
		refresh.error = error;
		// another upgrade is already running: follow it
		if (typeof data?.jobId === 'string') jobId = data.jobId;
	}

	// After a reboot request: reload once a panel answers that started after the request.
	$effect(() => {
		if (!rebooting) return;
		const since = Date.now();
		const check = async (): Promise<void> => {
			const answer = await readHealth();
			if (answer && cameBack(answer, since, Date.now())) location.reload();
		};
		return everyVisible(() => void check(), 3000);
	});

	type Package = Updates['packages'][number];
</script>

{#snippet nameCell(pkg: Package)}
	<div class="flex flex-wrap items-center gap-2">
		<span class="font-mono break-all">{pkg.name}</span>
		{#if pkg.security}
			<StatusBadge tone="warn" text={m.updates_security()} />
		{/if}
	</div>
	<div class="font-mono text-xs break-all text-muted-foreground md:hidden">
		{pkg.current}
	</div>
{/snippet}

{#if rebooting}
	<Notice icon={RotateCwIcon} spin title={m.updates_rebooting_title()} testid="rebooting">
		{m.updates_rebooting_description()}
	</Notice>
{:else}
	<FormError message={refresh.error ?? undefined} />

	{#if updates.rebootRequired}
		<Notice tone="warn" title={m.updates_reboot_title()} testid="reboot-required">
			<p>{m.updates_reboot_description()}</p>
			<div class="mt-3">
				<ConfirmForm
					action={routeAction('/services', 'reboot')}
					label={m.updates_reboot_action()}
					title={m.updates_reboot_confirm_title()}
					description={m.updates_reboot_confirm_description()}
					confirmLabel={m.updates_reboot_confirm()}
					done={() => void (rebooting = true)}
					failed={onRefused}
				/>
			</div>
		</Notice>
	{/if}

	<!-- the output of a running or finished upgrade comes first: it is what the page is about now -->
	{#if jobId}
		<SectionCard
			title={m.updates_job_title()}
			description={m.updates_job_description()}
			layout="stack"
			data-testid="upgrade-job"
		>
			<div><StatusBadge tone={jobTone} text={jobText} /></div>
			{#if jobEnd?.status === 'ok'}
				<Notice title={m.updates_job_done({ count: jobEnd.result?.upgraded ?? 0 })} />
			{:else if jobEnd?.status === 'failed'}
				<FormError message={m.updates_job_error({ error: jobEnd.error ?? '' })} />
			{/if}
			<LogView
				rows={jobLines}
				follow
				label={m.updates_job_log()}
				empty={running ? m.job_waiting() : undefined}
				class="h-72"
			/>
		</SectionCard>
	{/if}

	<SectionCard
		title={m.updates_title()}
		description={m.updates_description({
			count: updates.packages.length,
			checkedAt: formatDateTime(updates.checkedAt)
		})}
		layout="stack"
	>
		{#snippet tools()}
			<RefreshButton scope={refreshScope} />
			<form
				method="POST"
				action={routeAction('/services', 'refreshUpdates')}
				use:enhance={refresh.enhance}
			>
				<HeaderIconButton
					type="submit"
					label={m.action_refresh()}
					icon={RefreshCwIcon}
					loading={refresh.busy}
				/>
			</form>
			{#if updates.packages.length > 0 && !running}
				<ConfirmForm
					action={routeAction('/services', 'upgrade')}
					iconComponent={CircleArrowUpIcon}
					label={m.updates_upgrade_all()}
					title={m.updates_upgrade_title()}
					description={m.updates_upgrade_description({ count: updates.packages.length })}
					confirmLabel={m.updates_upgrade_confirm()}
					done={onUpgrade}
					failed={onRefused}
				/>
			{/if}
		{/snippet}

		<RecordTable
			label={m.updates_title()}
			items={updates.packages}
			empty={{ title: m.updates_empty_title(), description: m.updates_empty_description() }}
			rowKey={(pkg: Package) => pkg.name}
			row={() => ({ 'data-testid': 'package-row' })}
			columns={[
				{ label: m.updates_col_name(), main: true, cell: nameCell },
				{
					label: m.updates_col_current(),
					hideBelow: 'md',
					mono: true,
					text: (pkg: Package) => pkg.current
				},
				{
					label: m.updates_col_candidate(),
					mono: true,
					text: (pkg: Package) => pkg.candidate
				}
			]}
		/>
	</SectionCard>
{/if}
