<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { Updates } from '#lib/server/system.js';
	import type { ActionOutcome, LogRow } from '#lib/services.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';

	let { updates, upgradeJobId }: { updates: Updates; upgradeJobId: string | null } = $props();

	const MAX_LINES = 2000;
	type JobEnd = {
		status: 'ok' | 'failed';
		result: { upgraded?: number } | null;
		error: string | null;
	};

	let error = $state<string | null>(null);
	let refreshing = $state(false);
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

	function onUpgrade(result: ActionOutcome): void {
		const data =
			result.type === 'success'
				? (result.data as { ok?: boolean; error?: string; jobId?: string })
				: null;
		if (result.type === 'redirect') return;
		if (data?.ok && data.jobId) {
			error = null;
			jobId = data.jobId;
		} else {
			error = data?.error ?? m.services_error_invalid();
			if (data?.jobId) jobId = data.jobId;
		}
	}

	function onReboot(result: ActionOutcome): void {
		const data =
			result.type === 'success' ? (result.data as { ok?: boolean; error?: string }) : null;
		if (result.type === 'redirect') return;
		if (data?.ok) rebooting = true;
		else error = data?.error ?? m.services_error_invalid();
	}

	// After a reboot request: wait for the panel to go away and come back, then reload.
	$effect(() => {
		if (!rebooting) return;
		let sawDown = false;
		const check = async (): Promise<void> => {
			try {
				const res = await fetch('/api/health', { cache: 'no-store' });
				if (res.ok && sawDown) location.reload();
			} catch {
				sawDown = true;
			}
		};
		const timer = setInterval(() => void check(), 3000);
		return () => clearInterval(timer);
	});
</script>

{#if rebooting}
	<Alert.Root role="status" data-testid="rebooting">
		<RotateCwIcon class="animate-spin motion-reduce:animate-none" />
		<Alert.Title>{m.updates_rebooting_title()}</Alert.Title>
		<Alert.Description>{m.updates_rebooting_description()}</Alert.Description>
	</Alert.Root>
{:else}
	<FormError message={error ?? undefined} />

	{#if updates.rebootRequired}
		<Alert.Root
			role="status"
			data-testid="reboot-required"
			class="border-warning/30 bg-warning/15 text-warning *:data-[slot=alert-description]:text-warning/90"
		>
			<TriangleAlertIcon />
			<Alert.Title>{m.updates_reboot_title()}</Alert.Title>
			<Alert.Description>
				<p>{m.updates_reboot_description()}</p>
				<div class="mt-3">
					<ConfirmForm
						action="?tab=updates&/reboot"
						label={m.updates_reboot_action()}
						title={m.updates_reboot_confirm_title()}
						description={m.updates_reboot_confirm_description()}
						confirmLabel={m.updates_reboot_confirm()}
						onresult={onReboot}
					/>
				</div>
			</Alert.Description>
		</Alert.Root>
	{/if}

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.updates_title()}</h2></Card.Title>
			<Card.Description>
				{m.updates_description({
					count: updates.packages.length,
					checkedAt: formatDateTime(updates.checkedAt)
				})}
			</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			<div class="flex min-w-0 flex-wrap items-center gap-3">
				<form
					method="POST"
					action="?tab=updates&/refreshUpdates"
					use:enhance={() => {
						refreshing = true;
						return async ({ result, update }) => {
							refreshing = false;
							if (result.type === 'success' && (result.data as { ok?: boolean }).ok === false) {
								error = (result.data as { error?: string }).error ?? null;
							}
							await update({ reset: false });
						};
					}}
				>
					<LoadingButton
						type="submit"
						variant="secondary"
						size="icon"
						class="tap"
						loading={refreshing}
						aria-label={m.action_refresh()}
						title={m.action_refresh()}
					>
						{#if !refreshing}<RefreshCwIcon />{/if}
					</LoadingButton>
				</form>
				{#if updates.packages.length > 0 && !running}
					<ConfirmForm
						action="?tab=updates&/upgrade"
						label={m.updates_upgrade_all()}
						title={m.updates_upgrade_title()}
						description={m.updates_upgrade_description({ count: updates.packages.length })}
						confirmLabel={m.updates_upgrade_confirm()}
						onresult={onUpgrade}
					/>
				{/if}
			</div>
			{#if updates.packages.length === 0}
				<EmptyState title={m.updates_empty_title()} description={m.updates_empty_description()} />
			{:else}
				<Table.Root aria-label={m.updates_title()}>
					<Table.Header>
						<Table.Row>
							<Table.Head>{m.updates_col_name()}</Table.Head>
							<Table.Head class="hidden md:table-cell">{m.updates_col_current()}</Table.Head>
							<Table.Head>{m.updates_col_candidate()}</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each updates.packages as pkg (pkg.name)}
							<Table.Row data-testid="package-row">
								<Table.Cell class="align-top">
									<div class="flex flex-wrap items-center gap-2">
										<span class="font-mono break-all">{pkg.name}</span>
										{#if pkg.security}
											<StatusBadge tone="warn" text={m.updates_security()} />
										{/if}
									</div>
									<div class="font-mono text-xs break-all text-muted-foreground md:hidden">
										{pkg.current}
									</div>
								</Table.Cell>
								<Table.Cell class="hidden align-top font-mono md:table-cell">
									{pkg.current}
								</Table.Cell>
								<Table.Cell class="align-top font-mono break-all">{pkg.candidate}</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		</Card.Content>
	</Card.Root>

	{#if jobId}
		<Card.Root data-testid="upgrade-job">
			<Card.Header>
				<Card.Title><h2>{m.updates_job_title()}</h2></Card.Title>
				<Card.Description>{m.updates_job_description()}</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-4">
				<div><StatusBadge tone={jobTone} text={jobText} /></div>
				{#if jobEnd?.status === 'ok'}
					<Alert.Root role="status">
						<Alert.Title>
							{m.updates_job_done({ count: jobEnd.result?.upgraded ?? 0 })}
						</Alert.Title>
					</Alert.Root>
				{:else if jobEnd?.status === 'failed'}
					<FormError message={m.updates_job_error({ error: jobEnd.error ?? '' })} />
				{/if}
				{#if jobLines.length === 0 && running}
					<p class="text-sm text-muted-foreground">{m.updates_job_waiting()}</p>
				{/if}
				<LogView rows={jobLines} follow label={m.updates_job_log()} class="h-72" />
			</Card.Content>
		</Card.Root>
	{/if}
{/if}
