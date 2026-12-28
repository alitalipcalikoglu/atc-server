<script lang="ts">
	// One run of the history: how it went and what it wrote.
	import FetchedLog from '#lib/components/app/FetchedLog.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { fetchRunLog } from '#lib/fetch-log.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import {
		durationLabel,
		runErrorLabel,
		runKindLabel,
		runState,
		triggerLabels
	} from '#lib/backup-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import { isBackupRun } from '#lib/backups.js';
	import RunProblems from './RunProblems.svelte';
	import type { BackupData } from '#lib/server/backup/backup-view.js';

	let {
		open = $bindable(false),
		runId,
		data,
		onbrowse
	}: {
		open?: boolean;
		runId: number | null;
		data: BackupData;
		/** Opens the folder a restore wrote to. */
		onbrowse: (path: string) => void;
	} = $props();

	const names = $derived(Object.fromEntries(data.databases.map((d) => [d.id, d.name])));
	const runOf = $derived(
		[...data.runs, ...(data.lastFiles ? [data.lastFiles] : [])].find((r) => r.id === runId) ?? null
	);
</script>

<Dialog.Root bind:open>
	<Dialog.Content data-testid="run-dialog">
		{#if runOf}
			{@const r = runOf}
			<Dialog.Header>
				<Dialog.Title>{runKindLabel(r.kind, names)}</Dialog.Title>
				<Dialog.Description>
					{m.backup_run_dialog_desc({
						time: formatDateTime(r.startedAt),
						trigger: triggerLabels[r.trigger](),
						duration: durationLabel(r.seconds)
					})}
				</Dialog.Description>
			</Dialog.Header>
			<div class="grid min-w-0 gap-4">
				<div><StatusBadge {...runState(r)} /></div>
				{#if isBackupRun(r.kind) && ['warning', 'partial', 'failed'].includes(r.status)}
					{#key r.id}<RunProblems runId={r.id} />{/key}
				{/if}
				<FormError message={r.error ? runErrorLabel(r.error) : undefined} />
				{#if r.kind === 'restore' && r.log}
					<div class="flex min-w-0 flex-wrap items-center gap-2">
						<code class="min-w-0 flex-1 text-sm wrap-anywhere">{r.log}</code>
						<CopyButton value={r.log} label={m.backup_restore_path_label()} />
						<Button variant="outline" class="tap" onclick={() => onbrowse(r.log)}>
							{m.backup_restore_open()}
						</Button>
					</div>
				{:else}
					<!-- the log text is not in the page data: asked for when the dialog opens -->
					<FetchedLog
						of={runId}
						load={fetchRunLog}
						label={m.backup_run_log()}
						loadingText={m.backup_run_log_loading()}
						emptyText={m.backup_run_log_empty()}
						keepEmptyLines={false}
						class={DIALOG_LOG_CLASS}
					/>
				{/if}
				<div class="flex justify-end">
					<Dialog.Close>
						{#snippet child({ props })}
							<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
						{/snippet}
					</Dialog.Close>
				</div>
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
