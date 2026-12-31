<script lang="ts">
	// The windows of the release history: the log of a deploy, going back to one, deleting one.
	import DeployDiagnosis from '#lib/components/app/DeployDiagnosis.svelte';
	import { fetchDeployLog } from '#lib/fetch-log.js';
	import FetchedLog from '#lib/components/app/FetchedLog.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { releaseLabel } from '#lib/sites.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { act } from '#lib/action-url.js';
	import DbChangeNotice from '#lib/components/app/DbChangeNotice.svelte';
	import type { OrphanDir, Release } from '#lib/releases.js';

	let {
		releases,
		logOf = $bindable(null),
		rollbackTo = $bindable(null),
		deleting = $bindable(null),
		rollbackTitle,
		rollbackDescription,
		onjob
	}: {
		releases: readonly Release[];
		logOf?: Release | null;
		rollbackTo?: Release | null;
		deleting?: Release | OrphanDir | null;
		rollbackTitle: string;
		/** Impact text of the rollback confirm; receives the release directory name. */
		rollbackDescription: (release: string) => string;
		onjob: (jobId: string) => void;
	} = $props();

	const deletingLabel = $derived(
		deleting ? ('id' in deleting ? releaseLabel(deleting.releaseDir) : deleting.name) : ''
	);
	const deletingDir = $derived(
		deleting ? ('id' in deleting ? (deleting.releaseDir ?? '') : deleting.path) : ''
	);
	const deletingSize = $derived(
		deleting && (!('id' in deleting) || deleting.onDisk)
			? formatBytes(deleting.bytes ?? 0)
			: m.apps_release_off_disk()
	);
	const verbs = new RowActions();
	async function removeOne(): Promise<void> {
		const release = deletingLabel;
		await verbs.run('deleteRelease', { releaseDir: deletingDir }, () =>
			m.apps_release_deleted({ release })
		);
		deleting = null;
	}

	/** Database changes of the deploys made after the one to go back to, up to the live one. */
	const changesSince = $derived(
		rollbackTo === null
			? []
			: releases.flatMap((r) =>
					r.id > rollbackTo!.id && r.dbChange && r.status !== 'running'
						? [{ id: r.id, at: r.startedAt, change: r.dbChange }]
						: []
				)
	);
	// the log is not in the page data: `FetchedLog` asks for it when the dialog opens
	let logText = $state('');
</script>

<Dialog.Root
	bind:open={
		() => logOf !== null,
		(v) => {
			if (!v) logOf = null;
		}
	}
>
	<Dialog.Content data-testid="release-log-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.sites_release_log_title()}</Dialog.Title>
			<Dialog.Description>
				{logOf ? m.sites_release_log_desc({ date: formatDateTime(logOf.startedAt) }) : ''}
			</Dialog.Description>
		</Dialog.Header>
		<div class="grid min-w-0 gap-4">
			{#if logOf?.error}
				<p class="text-sm text-destructive">{m.job_error({ error: logOf.error })}</p>
				<DeployDiagnosis log={logText} error={logOf.error} />
			{/if}
			<FetchedLog
				of={logOf?.id ?? null}
				load={fetchDeployLog}
				label={m.job_log()}
				loadingText={m.sites_release_log_loading()}
				bind:text={logText}
				class={DIALOG_LOG_CLASS}
			/>
			<div class="flex justify-end">
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
					{/snippet}
				</Dialog.Close>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

<ConfirmButton
	bind:open={
		() => deleting !== null,
		(v) => {
			if (!v) deleting = null;
		}
	}
	trigger={false}
	label={m.apps_release_delete()}
	title={m.apps_release_delete_title({ release: deletingLabel })}
	description={m.apps_release_delete_desc({ release: deletingLabel, size: deletingSize })}
	confirmLabel={m.apps_release_delete_confirm()}
	onconfirm={removeOne}
/>

{#if rollbackTo}
	<FormDialog
		bind:open={
			() => rollbackTo !== null,
			(v) => {
				if (!v) rollbackTo = null;
			}
		}
		title={rollbackTitle}
		description={rollbackDescription(releaseLabel(rollbackTo.releaseDir))}
		action={act('rollback')}
		fields={{ releaseDir: rollbackTo.releaseDir ?? '' }}
		submitLabel={m.sites_rollback_submit()}
		onjob={(id: string) => onjob(id)}
	>
		{#if changesSince.length > 0}<DbChangeNotice changes={changesSince} />{/if}
	</FormDialog>
{/if}
