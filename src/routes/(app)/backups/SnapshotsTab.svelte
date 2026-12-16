<script lang="ts">
	import { resolve } from '$app/paths';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		SNAPSHOT_FILTERS,
		snapshotKind,
		type ActiveBackup,
		type SnapshotFilter
	} from '#lib/backups.js';
	import { filterLabels, tagLabel } from '#lib/backup-labels.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import type { BackupData } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import FilterTabs from '#lib/components/app/FilterTabs.svelte';
	import type { ActionOutcome } from '#lib/services.js';
	import { actionUrl } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import { SNAPSHOT_LIMIT } from '#lib/backups.js';

	let {
		data,
		tag,
		active = $bindable(null)
	}: { data: BackupData; tag: string; active: ActiveBackup } = $props();

	const names = $derived(Object.fromEntries(data.databases.map((d) => [d.id, d.name])));
	const filterHref = (f: string) =>
		resolve(
			localizeHref(
				f === 'all' ? '/backups?tab=snapshots' : `/backups?tab=snapshots&tag=${f}`
			) as ResolvablePath
		);
	const restorePath = (log: string) => log.split('\n')[0] ?? log;
	// the bare `db` tag only groups the filter; the `db:<name>` tag beside it says which database
	const visibleTags = (tags: string[]): string[] =>
		tags.filter((t) => t !== 'db' || !tags.some((x) => x.startsWith('db:')));
</script>

{#if data.restores.length > 0}
	<Card.Root data-testid="restore-results">
		<Card.Header>
			<Card.Title><h2>{m.backup_restores_title()}</h2></Card.Title>
			<Card.Description>{m.backup_restores_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="divide-y">
			{#each data.restores as r (r.id)}
				<div
					class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
					data-testid="restore-result"
				>
					<div class="min-w-0 flex-1 basis-56">
						<div class="text-sm font-medium">
							{m.backup_restore_row_title({ time: formatDateTime(r.startedAt) })}
						</div>
						<p class="text-sm text-muted-foreground">{m.backup_restore_row_desc()}</p>
						<code class="text-sm break-all" data-testid="restore-path">{restorePath(r.log)}</code>
					</div>
					<div class="flex flex-wrap items-center gap-2">
						<CopyButton
							value={restorePath(r.log)}
							label={m.backup_restore_path_label()}
							text={m.backup_restore_copy()}
						/>
						<Button
							variant="outline"
							class="tap"
							onclick={() => (active = { kind: 'browse', path: restorePath(r.log) })}
						>
							{m.backup_restore_open()}
						</Button>
						<ConfirmForm
							action={actionUrl(page.url.search, 'deleteRestore')}
							fields={{ id: String(r.id) }}
							label={m.backup_restore_delete()}
							title={m.backup_restore_delete_title()}
							description={m.backup_restore_delete_desc({ path: restorePath(r.log) })}
							confirmLabel={m.backup_restore_delete_confirm()}
							onresult={(res: ActionOutcome) => {
								if (res.type === 'success' && res.data?.ok)
									toast.success(m.backup_restore_deleted());
								else if (res.type === 'success' && typeof res.data?.error === 'string')
									toast.error(res.data.error);
							}}
						/>
					</div>
				</div>
			{/each}
		</Card.Content>
	</Card.Root>
{/if}

<Card.Root>
	<ListHeader title={m.backup_snapshots_title()} description={m.backup_snapshots_desc()}>
		<RefreshButton scope="backups" />
		{#if data.snapshots && data.snapshots.length > 0}
			<DangerIconButton
				label={m.backup_snapshots_delete_all()}
				onclick={() =>
					(active = {
						kind: 'deleteAllSnapshots',
						count: data.snapshots?.length ?? 0,
						filter: data.snapshotFilter
					})}
			/>
		{/if}
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		{#if !data.installed || !data.repo}
			<EmptyState
				icon={ArchiveIcon}
				title={m.backup_no_repo_title()}
				description={m.backup_no_repo_desc()}
			/>
		{:else}
			<FilterTabs
				value={tag as SnapshotFilter}
				options={SNAPSHOT_FILTERS.map((f) => ({ value: f, label: filterLabels[f]() }))}
				label={m.backup_filter_label()}
				href={filterHref}
			/>
			{#if !data.snapshots}
				<p class="text-sm text-destructive" role="alert">{m.backup_snapshots_error()}</p>
			{:else if data.snapshots.length === 0}
				<EmptyState
					icon={ArchiveIcon}
					title={m.backup_snapshots_empty_title()}
					description={m.backup_snapshots_empty_desc()}
				/>
			{:else}
				<Table.Root aria-label={m.backup_snapshots_table()} data-testid="snapshots-table">
					<Table.Header>
						<Table.Row>
							<Table.Head>{m.backup_col_snapshot()}</Table.Head>
							<Table.Head>{m.backup_col_tags()}</Table.Head>
							<Table.Head class="hidden lg:table-cell">{m.backup_col_paths()}</Table.Head>
							<Table.Head class="hidden sm:table-cell">{m.backup_col_size()}</Table.Head>
							<Table.Head class="text-right">
								<span class="sr-only">{m.backup_col_actions()}</span>
							</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each data.snapshots as s (s.id)}
							{@const kind = snapshotKind(s.tags)}
							{@const dbName = kind.kind === 'db' ? names[kind.id] : undefined}
							<Table.Row data-testid="snapshot-row" data-kind={kind.kind} data-id={s.shortId}>
								<Table.Cell class="whitespace-normal">
									<div class="flex flex-col">
										<code class="text-sm">{s.shortId}</code>
										<span class="text-sm text-muted-foreground">{formatDateTime(s.time)}</span>
									</div>
								</Table.Cell>
								<Table.Cell class="whitespace-normal">
									<div class="flex flex-wrap gap-1.5">
										{#each visibleTags(s.tags) as t (t)}
											<StatusBadge tone="muted" icon={false} text={tagLabel(t, names)} />
										{/each}
									</div>
								</Table.Cell>
								<Table.Cell
									class="hidden max-w-xs text-sm break-all whitespace-normal lg:table-cell"
								>
									<span class="text-muted-foreground">{s.hostname}</span>
									{s.paths.join(', ')}
								</Table.Cell>
								<Table.Cell class="hidden text-sm whitespace-nowrap sm:table-cell">
									{s.bytes === null ? '-' : formatBytes(s.bytes)}
								</Table.Cell>
								<Table.Cell class="text-right whitespace-nowrap">
									<DropdownMenu.Root>
										<DropdownMenu.Trigger>
											{#snippet child({ props })}
												<Button
													{...props}
													variant="outline"
													size="icon"
													class="tap"
													aria-label={m.backup_snapshot_menu({ id: s.shortId })}
												>
													<EllipsisIcon />
												</Button>
											{/snippet}
										</DropdownMenu.Trigger>
										<DropdownMenu.Content align="end" class="w-auto min-w-44">
											{#if kind.kind === 'files'}
												<DropdownMenu.Item
													class="tap whitespace-nowrap"
													onSelect={() =>
														(active = { kind: 'restore', snapshot: s.id, shortId: s.shortId })}
												>
													<HistoryIcon />{m.backup_snapshot_restore()}
												</DropdownMenu.Item>
											{:else if kind.kind === 'db' && dbName}
												<DropdownMenu.Item
													class="tap whitespace-nowrap"
													onSelect={() =>
														(active = {
															kind: 'pullDump',
															snapshot: s.id,
															shortId: s.shortId,
															databaseId: kind.id,
															name: dbName
														})}
												>
													<DatabaseIcon />{m.backup_snapshot_pull()}
												</DropdownMenu.Item>
											{/if}
											{#if kind.kind === 'files' || (kind.kind === 'db' && dbName)}
												<DropdownMenu.Separator />
											{/if}
											<DropdownMenu.Item
												class="tap whitespace-nowrap"
												variant="destructive"
												onSelect={() =>
													(active = {
														kind: 'deleteSnapshot',
														snapshot: s.id,
														shortId: s.shortId,
														label: visibleTags(s.tags)
															.map((t) => tagLabel(t, names))
															.join(', '),
														time: formatDateTime(s.time)
													})}
											>
												<Trash2Icon />{m.backup_snapshot_delete()}
											</DropdownMenu.Item>
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
				{#if data.snapshots.length >= SNAPSHOT_LIMIT}
					<p class="text-sm text-muted-foreground" data-testid="snapshots-capped">
						{m.backup_snapshots_capped({ count: SNAPSHOT_LIMIT })}
					</p>
				{/if}
			{/if}
		{/if}
	</Card.Content>
</Card.Root>
