<script lang="ts">
	import { untrack } from 'svelte';
	import { fetchDeployLog } from '#lib/apps.js';
	import { page } from '$app/state';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import { postAction } from '#lib/post-action.js';
	import * as m from '#lib/paraglide/messages.js';
	import { deploySeconds, releaseLabel, shortCommit, splitDuration } from '#lib/sites.js';

	type Status = 'running' | 'ok' | 'failed' | 'rolled_back';
	type Kind = 'git' | 'archive' | 'rollback';
	type Release = {
		id: number;
		kind: Kind;
		status: Status;
		actor: string;
		startedAt: string;
		finishedAt: string | null;
		releaseDir: string | null;
		commit: string | null;
		error: string | null;
		/** Whether the release directory still exists and how much it takes (apps only). */
		onDisk?: boolean;
		bytes?: number | null;
	};
	/** A release directory without a deploy record (leftover of an interrupted run). */
	type OrphanDir = { name: string; path: string; bytes: number | null; mtime: string };
	/** Disk bookkeeping of an app's releases; the page that offers cleanup actions passes it. */
	export type ReleaseCleanup = {
		dirCount: number;
		dirBytes: number;
		failed: { records: number; bytes: number };
		orphans: OrphanDir[];
	};

	let {
		releases,
		current,
		rollbackTitle,
		rollbackDescription,
		onjob,
		cleanup = null,
		onfiles
	}: {
		releases: readonly Release[];
		current: string | null;
		rollbackTitle: string;
		/** Impact text of the rollback confirm; receives the release directory name. */
		rollbackDescription: (release: string) => string;
		onjob: (jobId: string) => void;
		/** Enables the delete actions (row, failed, leftovers); the page must offer the actions. */
		cleanup?: ReleaseCleanup | null;
		/** Opens the release directory in the file manager; absent, the menu has no such item. */
		onfiles?: (release: Release) => void;
	} = $props();
	let deleting = $state<Release | OrphanDir | null>(null);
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
	const canDelete = (r: Release): boolean =>
		cleanup !== null && r.status !== 'running' && r.releaseDir !== null && !isCurrent(r);

	async function removeOne(): Promise<void> {
		if (!deleting) return;
		const label = deletingLabel;
		const res = await postAction(act('deleteRelease'), { releaseDir: deletingDir });
		deleting = null;
		if (res.ok) toast.success(m.apps_release_deleted({ release: label }));
		else toast.error(res.error);
	}
	async function removeFailed(): Promise<void> {
		const res = await postAction(act('deleteFailedReleases'), {});
		if (res.ok) toast.success(m.apps_release_failed_deleted({ count: Number(res.data.records) }));
		else toast.error(res.error);
	}
	async function removeOrphans(): Promise<void> {
		const res = await postAction(act('deleteOrphanDirs'), {});
		if (res.ok) toast.success(m.apps_orphans_deleted({ count: Number(res.data.dirs) }));
		else toast.error(res.error);
	}

	let logOf = $state<Release | null>(null);
	let rollbackTo = $state<Release | null>(null);

	const kindLabels: Record<Kind, () => string> = {
		git: m.sites_release_kind_git,
		archive: m.sites_release_kind_archive,
		rollback: m.sites_release_kind_rollback
	};
	const statusLabels: Record<Status, () => string> = {
		running: m.sites_release_status_running,
		ok: m.sites_release_status_ok,
		failed: m.sites_release_status_failed,
		rolled_back: m.sites_release_status_rolled_back
	};
	const statusTones: Record<Status, Tone> = {
		running: 'info',
		ok: 'ok',
		failed: 'err',
		rolled_back: 'warn'
	};
	// the newest successful release that points at the live directory is the current one
	const currentId = $derived(
		releases.find((r) => r.status === 'ok' && r.releaseDir !== null && r.releaseDir === current)?.id
	);
	const isCurrent = (r: Release): boolean => r.id === currentId;
	const canRollback = (r: Release): boolean =>
		r.status === 'ok' && r.kind !== 'rollback' && r.releaseDir !== null && r.releaseDir !== current;

	function duration(r: Release): string {
		const s = deploySeconds(r.startedAt, r.finishedAt);
		if (s === null) return '';
		const d = splitDuration(s);
		return d.minutes > 0
			? m.sites_duration_minutes({ minutes: d.minutes, seconds: d.seconds })
			: m.sites_duration_seconds({ seconds: d.seconds });
	}
	// the log is not in the page data: fetched when the dialog opens
	let logText = $state<{ id: number; text: string } | null>(null);
	$effect(() => {
		const r = logOf;
		if (!r) return;
		untrack(() => {
			logText = null;
			void fetchDeployLog(r.id).then((text) => {
				if (logOf?.id === r.id) logText = { id: r.id, text };
			});
		});
	});
	const logRows = $derived(
		logText && logText.id === logOf?.id
			? logText.text.split('\n').map((text, id) => ({ id, text }))
			: []
	);
	const act = (name: string): string => `${page.url.search ? `${page.url.search}&` : '?'}/${name}`;
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_releases_title()}</h2></Card.Title>
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
			{m.sites_releases_desc()}
			{#if cleanup}
				<span data-testid="releases-disk">
					{m.apps_releases_disk_total({
						count: cleanup.dirCount,
						size: formatBytes(cleanup.dirBytes)
					})}
				</span>
			{/if}
		</Card.Description>
		{#if cleanup && cleanup.failed.records > 0}
			<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-start">
				<ConfirmButton
					iconComponent={Trash2Icon}
					label={m.apps_release_delete_failed()}
					title={m.apps_release_delete_failed_title()}
					description={m.apps_release_delete_failed_desc({
						count: cleanup.failed.records,
						size: formatBytes(cleanup.failed.bytes)
					})}
					confirmLabel={m.apps_release_delete_confirm()}
					onconfirm={removeFailed}
				/>
			</Card.Action>
		{/if}
	</Card.Header>
	<Card.Content>
		{#if releases.length === 0}
			<EmptyState
				icon={HistoryIcon}
				title={m.sites_releases_empty_title()}
				description={m.sites_releases_empty_desc()}
			/>
		{:else}
			<Table.Root aria-label={m.sites_releases_table()} data-testid="releases-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.sites_col_date()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.sites_col_kind()}</Table.Head>
						<Table.Head>{m.sites_col_status()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.sites_col_commit()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.sites_col_duration()}</Table.Head>
						{#if cleanup}
							<Table.Head class="hidden text-right sm:table-cell">{m.sites_col_size()}</Table.Head>
						{/if}
						<Table.Head class="text-right">
							<span class="sr-only">{m.sites_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each releases as r (r.id)}
						<Table.Row data-testid="release-row" data-status={r.status} data-current={isCurrent(r)}>
							<Table.Cell class="whitespace-nowrap">
								{formatDateTime(r.startedAt)}
								<div class="text-xs text-muted-foreground">{releaseLabel(r.releaseDir)}</div>
							</Table.Cell>
							<Table.Cell class="hidden whitespace-nowrap sm:table-cell">
								{kindLabels[r.kind]()}
							</Table.Cell>
							<Table.Cell>
								<div class="flex flex-wrap gap-1.5">
									<StatusBadge tone={statusTones[r.status]} text={statusLabels[r.status]()} />
									{#if isCurrent(r)}
										<span data-testid="release-current">
											<StatusBadge tone="info" text={m.sites_release_current()} />
										</span>
									{/if}
								</div>
							</Table.Cell>
							<Table.Cell class="hidden font-mono text-xs md:table-cell">
								{shortCommit(r.commit)}
							</Table.Cell>
							<Table.Cell class="hidden whitespace-nowrap md:table-cell">{duration(r)}</Table.Cell>
							{#if cleanup}
								<Table.Cell
									class="hidden text-right whitespace-nowrap sm:table-cell"
									data-testid="release-size"
								>
									{#if r.onDisk}
										{formatBytes(r.bytes ?? 0)}
									{:else if r.releaseDir}
										<span class="text-muted-foreground">{m.apps_release_off_disk()}</span>
									{/if}
								</Table.Cell>
							{/if}
							<Table.Cell class="text-right whitespace-nowrap">
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="outline"
												size="icon"
												class="tap"
												aria-label={m.sites_release_menu({ date: formatDateTime(r.startedAt) })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										<DropdownMenu.Item class="tap" onSelect={() => (logOf = r)}>
											<FileTextIcon />{m.sites_release_log()}
										</DropdownMenu.Item>
										{#if onfiles && r.onDisk}
											<DropdownMenu.Item class="tap" onSelect={() => onfiles(r)}>
												<FolderOpenIcon />{m.apps_release_files()}
											</DropdownMenu.Item>
										{/if}
										{#if canRollback(r)}
											<DropdownMenu.Item class="tap" onSelect={() => (rollbackTo = r)}>
												<Undo2Icon />{m.sites_release_rollback()}
											</DropdownMenu.Item>
										{/if}
										{#if canDelete(r)}
											<DropdownMenu.Item
												class="tap text-destructive"
												onSelect={() => (deleting = r)}
											>
												<Trash2Icon />{m.apps_release_delete()}
											</DropdownMenu.Item>
										{/if}
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>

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
			{/if}
			{#if logText === null}
				<p class="text-sm text-muted-foreground" aria-busy="true">
					{m.sites_release_log_loading()}
				</p>
			{:else}
				<LogView rows={logRows} label={m.job_log()} class={DIALOG_LOG_CLASS} />
			{/if}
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

{#if cleanup && cleanup.orphans.length > 0}
	<Card.Root data-testid="orphan-dirs">
		<Card.Header>
			<Card.Title><h2>{m.apps_orphans_title()}</h2></Card.Title>
			<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
				{m.apps_orphans_desc()}
			</Card.Description>
			<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-start">
				<ConfirmButton
					iconComponent={Trash2Icon}
					label={m.apps_orphans_delete_all()}
					title={m.apps_orphans_delete_all_title()}
					description={m.apps_orphans_delete_all_desc({
						count: cleanup.orphans.length,
						size: formatBytes(cleanup.orphans.reduce((a, d) => a + (d.bytes ?? 0), 0))
					})}
					confirmLabel={m.apps_release_delete_confirm()}
					onconfirm={removeOrphans}
				/>
			</Card.Action>
		</Card.Header>
		<Card.Content>
			<Table.Root aria-label={m.apps_orphans_title()}>
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.files_col_name()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.files_col_modified()}</Table.Head>
						<Table.Head class="text-right">{m.sites_col_size()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.sites_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each cleanup.orphans as d (d.path)}
						<Table.Row data-testid="orphan-row" data-name={d.name}>
							<Table.Cell class="font-mono text-xs break-all">{d.name}</Table.Cell>
							<Table.Cell class="hidden whitespace-nowrap sm:table-cell">
								{formatDateTime(d.mtime)}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								{formatBytes(d.bytes ?? 0)}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<Button
									variant="outline"
									size="icon"
									class="tap"
									aria-label={m.apps_orphan_delete({ name: d.name })}
									title={m.apps_orphan_delete({ name: d.name })}
									onclick={() => (deleting = d)}
								>
									<Trash2Icon />
								</Button>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</Card.Content>
	</Card.Root>
{/if}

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
		onsuccess={(data: Record<string, unknown>) => onjob(String(data.jobId))}
	/>
{/if}
