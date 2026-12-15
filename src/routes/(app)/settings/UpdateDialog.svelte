<script lang="ts">
	import { untrack } from 'svelte';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { phaseLabel, runStatusLabels, runStatusTones } from '#lib/update-labels.js';
	import {
		formatVersion,
		isFinished,
		keptPrevious,
		pollOutcome,
		releaseVersion,
		UPDATE_POLL_MS,
		type UpdateRunView
	} from '#lib/updates.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		updateId = $bindable(null),
		title,
		onfinish
	}: {
		/** The run to follow; null closes the dialog. */
		updateId: string | null;
		title: string;
		/** Called once when the run reached a final state. */
		onfinish?: () => void;
	} = $props();

	let run = $state<UpdateRunView | null>(null);
	let restarting = $state(false);

	// Polls the run every UPDATE_POLL_MS. While the panel restarts the request fails; that is shown as
	// "restarting" and the polling simply goes on until the new panel answers.
	$effect(() => {
		const id = updateId;
		if (!id) return;
		untrack(() => {
			run = null;
			restarting = false;
		});
		let stopped = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const poll = async (): Promise<void> => {
			let outcome: ReturnType<typeof pollOutcome>;
			try {
				const res = await fetch(`/api/updates/${id}`, { cache: 'no-store' });
				outcome = pollOutcome(res.status, res.ok ? await res.json() : null);
			} catch {
				outcome = { kind: 'restarting' };
			}
			if (stopped) return;
			if (outcome.kind === 'restarting') {
				restarting = true;
			} else {
				restarting = false;
				run = outcome.run;
				if (isFinished(outcome.run.status)) {
					onfinish?.();
					return;
				}
			}
			timer = setTimeout(() => void poll(), UPDATE_POLL_MS);
		};
		void poll();
		return () => {
			stopped = true;
			clearTimeout(timer);
		};
	});

	const rows = $derived((run?.log ?? []).map((text, id) => ({ id, text })));
	const status = $derived(run?.status ?? 'running');
	const finished = $derived(isFinished(status));
	const newVersion = $derived(
		formatVersion(run?.release ? releaseVersion(run.release) : (run?.version ?? ''))
	);
</script>

<Dialog.Root
	bind:open={
		() => updateId !== null,
		(v) => {
			if (!v) updateId = null;
		}
	}
>
	<Dialog.Content data-testid="update-dialog" class="max-h-[calc(100dvh-2rem)] overflow-y-auto">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>{m.selfupdate_progress_desc()}</Dialog.Description>
		</Dialog.Header>
		<div class="grid min-w-0 gap-4">
			<div class="flex flex-wrap items-center gap-2">
				<StatusBadge tone={runStatusTones[status]} text={runStatusLabels[status]()} />
				{#if run?.phase && !finished}
					<span class="text-sm text-muted-foreground" data-testid="update-phase">
						{m.selfupdate_phase({ phase: phaseLabel(run.phase) })}
					</span>
				{/if}
			</div>
			{#if restarting && !finished}
				<p class="text-sm" role="status" data-testid="update-restarting">
					{m.selfupdate_restarting()}
				</p>
			{/if}
			{#if status === 'done'}
				<Alert.Root role="status" data-testid="update-done">
					<CircleCheckIcon />
					<Alert.Title>{m.selfupdate_done_title()}</Alert.Title>
					<Alert.Description>
						{m.selfupdate_done_version({ version: newVersion })}
					</Alert.Description>
				</Alert.Root>
			{:else if keptPrevious(status)}
				<div data-testid="update-failed">
					<FormError
						title={m.selfupdate_failed_title()}
						message={`${run?.error ?? ''} ${m.selfupdate_failed_live()}`.trim()}
					/>
				</div>
			{/if}
			{#if rows.length === 0}
				<p class="text-sm text-muted-foreground">{m.selfupdate_log_waiting()}</p>
			{:else}
				<LogView {rows} follow label={m.selfupdate_log()} class={DIALOG_LOG_CLASS} />
			{/if}
			<div class="flex flex-wrap justify-end gap-2">
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
					{/snippet}
				</Dialog.Close>
				{#if status === 'done'}
					<Button class="tap" onclick={() => location.reload()}>{m.selfupdate_reload()}</Button>
				{/if}
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
