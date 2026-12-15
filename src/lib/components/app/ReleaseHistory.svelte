<script lang="ts">
	import { page } from '$app/state';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import DialogSizeToggle from '#lib/components/app/DialogSizeToggle.svelte';
	import { DIALOG_SIZE_CLASSES, type DialogSize } from '#lib/dialog-size.js';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatDateTime } from '#lib/format.js';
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
		log: string;
	};

	let {
		releases,
		current,
		rollbackTitle,
		rollbackDescription,
		onjob
	}: {
		releases: readonly Release[];
		current: string | null;
		rollbackTitle: string;
		/** Impact text of the rollback confirm; receives the release directory name. */
		rollbackDescription: (release: string) => string;
		onjob: (jobId: string) => void;
	} = $props();

	let logOf = $state<Release | null>(null);
	// the log dialog's size: compact by default, wider and taller for reading
	let logSize = $state<DialogSize>('sm');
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
	const logRows = $derived(logOf ? logOf.log.split('\n').map((text, id) => ({ id, text })) : []);
	const act = (name: string): string => `${page.url.search ? `${page.url.search}&` : '?'}/${name}`;
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_releases_title()}</h2></Card.Title>
		<Card.Description>{m.sites_releases_desc()}</Card.Description>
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
										{#if canRollback(r)}
											<DropdownMenu.Item class="tap" onSelect={() => (rollbackTo = r)}>
												<Undo2Icon />{m.sites_release_rollback()}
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
	<Dialog.Content
		data-testid="release-log-dialog"
		data-size={logSize}
		class={DIALOG_SIZE_CLASSES[logSize].content}
	>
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
			<div class="flex justify-end">
				<DialogSizeToggle bind:size={logSize} />
			</div>
			<LogView rows={logRows} label={m.job_log()} class={DIALOG_SIZE_CLASSES[logSize].log} />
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
