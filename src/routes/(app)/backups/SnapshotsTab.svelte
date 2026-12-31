<script lang="ts">
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
	import { Button } from '#lib/components/ui/button/index.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		SNAPSHOT_FILTERS,
		snapshotKind,
		type ActiveBackup,
		type SnapshotFilter
	} from '#lib/backups.js';
	import { filterLabels, tagLabel, tagTone } from '#lib/backup-labels.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import type { BackupData } from '#lib/server/backup/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import FilterTabs from '#lib/components/app/FilterTabs.svelte';
	import { act } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import { isUnmarked, LISTED_TAG, isOriginTag } from '#lib/backups.js';
	import ListPagination from '#lib/components/app/ListPagination.svelte';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import Muted from '#lib/components/app/Muted.svelte';

	type SnapshotView = NonNullable<BackupData['snapshots']>[number];

	let {
		data,
		tag,
		active = $bindable(null)
	}: { data: BackupData; tag: string; active: ActiveBackup } = $props();

	const names = $derived(Object.fromEntries(data.databases.map((d) => [d.id, d.name])));
	const repo = $derived(data.repoId ?? '');
	// another repository or filter starts on the first page
	const listHref = (wanted: { repo?: string; tag?: string; page?: number }) => {
		const next = { repo, tag, ...wanted };
		const other = next.repo && next.repo !== data.repos[0]?.id ? `&repo=${next.repo}` : '';
		const filter = next.tag === 'all' ? '' : `&tag=${next.tag}`;
		const page = next.page && next.page > 1 ? `&page=${next.page}` : '';
		return href(`/backups?tab=snapshots${other}${filter}${page}`);
	};
	/** Where the backup server refuses to delete, there is nothing to press for it. */
	const deletable = $derived((data.repos.find((r) => r.id === repo)?.undeletable ?? 'no') === 'no');
	const restorePath = (log: string) => log.split('\n')[0] ?? log;
	// the bare `db` and `docker` tags only group the filter; the tag beside them says which one. The
	// mark of a backup with a list of parts is the panel's own
	const visibleTags = (tags: string[]): string[] =>
		tags
			.filter((t) => t !== LISTED_TAG && !isOriginTag(t))
			.filter((t, _, left) => (t !== 'db' && t !== 'docker') || left.length === 1);
</script>

{#snippet snapshotCell(s: SnapshotView)}
	<div class="flex flex-col">
		<code class="text-sm">{s.shortId}</code>
		<span class="break-normal whitespace-nowrap">
			<Muted as="span" data-testid="snapshot-time">{formatDateTime(s.time)}</Muted>
		</span>
	</div>
{/snippet}

{#snippet tagsCell(s: SnapshotView)}
	<div class="flex flex-wrap gap-1.5">
		{#each visibleTags(s.tags) as t (t)}
			<StatusBadge tone={tagTone(t)} icon={false} text={tagLabel(t, names)} />
		{/each}
		{#if isUnmarked(s.tags)}
			<StatusBadge tone="muted" icon={false} text={m.backup_tag_unmarked()} />
		{/if}
	</div>
{/snippet}

{#snippet pathsCell(s: SnapshotView)}
	<span class="text-muted-foreground">{s.hostname}</span>
	{s.paths.join(', ')}
{/snippet}

{#if data.restores.length > 0}
	<SectionCard
		title={m.backup_restores_title()}
		description={m.backup_restores_desc()}
		layout="rows"
		data-testid="restore-results"
	>
		{#each data.restores as r (r.id)}
			<div
				class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
				data-testid="restore-result"
			>
				<div class="min-w-0 flex-1 basis-56">
					<div class="text-sm font-medium">
						{m.backup_restore_row_title({ time: formatDateTime(r.startedAt) })}
					</div>
					<Muted>{m.backup_restore_row_desc()}</Muted>
					<code class="text-sm wrap-anywhere" data-testid="restore-path">{restorePath(r.log)}</code>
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
					<Button variant="outline" class="tap" href={href(`/backups/restores/${r.id}`)}>
						{m.restore_contents()}
					</Button>
					<ConfirmForm
						action={act('deleteRestore')}
						fields={{ id: String(r.id) }}
						label={m.backup_restore_delete()}
						title={m.backup_restore_delete_title()}
						description={m.backup_restore_delete_desc({ path: restorePath(r.log) })}
						confirmLabel={m.backup_restore_delete_confirm()}
						done={() => m.backup_restore_deleted()}
					/>
				</div>
			</div>
		{/each}
	</SectionCard>
{/if}

{#if data.otherHosts.length > 0}
	<Notice tone="info" title={m.backup_other_hosts_title()} testid="backups-other-hosts">
		{m.backup_other_hosts_desc()}
		<ul class="mt-2 flex flex-col gap-2">
			{#each data.otherHosts as o (`${o.host} ${o.server}`)}
				<li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
					<span class="min-w-0 wrap-anywhere">
						{o.server
							? m.backup_other_hosts_item_id({
									host: o.host,
									server: o.server.slice(0, 8),
									count: o.count
								})
							: m.backup_other_hosts_item({ host: o.host, count: o.count })}
					</span>
					<Button
						variant="outline"
						size="sm"
						class="tap"
						onclick={() =>
							(active = {
								kind: 'adoptHost',
								host: o.host,
								server: o.server,
								count: o.count
							})}
					>
						{m.backup_other_host_adopt()}
					</Button>
				</li>
			{/each}
		</ul>
	</Notice>
{/if}

<SectionCard
	title={m.backup_snapshots_title()}
	description={m.backup_snapshots_desc()}
	layout="stack"
>
	{#snippet tools()}
		<RefreshButton scope="backups" />
		{#if deletable && data.snapshotPages.own > 0}
			<DangerIconButton
				label={m.backup_snapshots_delete_all()}
				onclick={() =>
					(active = {
						kind: 'deleteAllSnapshots',
						repo,
						count: data.snapshotPages.own,
						others: data.snapshotPages.total - data.snapshotPages.own,
						filter: data.snapshotFilter
					})}
			/>
		{/if}
	{/snippet}

	{#if (!data.installed && !data.unread) || data.repos.length === 0}
		<EmptyState
			icon={ArchiveIcon}
			title={m.backup_no_repo_title()}
			description={m.backup_no_repo_desc()}
		/>
	{:else}
		{#if data.repos.length > 1}
			<FilterTabs
				value={repo}
				options={data.repos.map((r) => ({ value: r.id, label: r.name }))}
				label={m.backup_col_repo()}
				href={(id: string) => listHref({ repo: id })}
			/>
		{/if}
		{#if !deletable}
			<Muted data-testid="snapshots-undeletable">{m.backup_undeletable_note()}</Muted>
		{/if}
		<FilterTabs
			value={tag as SnapshotFilter}
			options={SNAPSHOT_FILTERS.map((f) => ({ value: f, label: filterLabels[f]() }))}
			label={m.backup_filter_label()}
			href={(f: string) => listHref({ tag: f })}
		/>
		{#if !data.snapshots && data.pending}
			<div
				class="flex flex-col gap-2"
				role="status"
				aria-busy="true"
				aria-label={m.backup_snapshots_loading()}
			>
				{#each { length: 8 }, i (i)}<Skeleton class="h-12 w-full" />{/each}
			</div>
		{:else if !data.snapshots}
			<p class="text-sm text-destructive" role="alert">
				{data.snapshotsError ?? m.backup_snapshots_error()}
			</p>
		{:else}
			{#if data.snapshots.some((s) => isUnmarked(s.tags))}
				<Notice tone="info" title={m.backup_unmarked_title()} testid="snapshots-unmarked">
					{m.backup_unmarked_desc()}
				</Notice>
			{/if}
			<RecordTable
				label={m.backup_snapshots_table()}
				testid="snapshots-table"
				items={data.snapshots}
				pageSize={Infinity}
				empty={{
					icon: ArchiveIcon,
					title: m.backup_snapshots_empty_title(),
					description: m.backup_snapshots_empty_desc()
				}}
				rowKey={(s: SnapshotView) => s.id}
				row={(s: SnapshotView) => ({
					'data-testid': 'snapshot-row',
					'data-kind': snapshotKind(s.tags).kind,
					'data-id': s.shortId
				})}
				columns={[
					{ label: m.backup_col_snapshot(), wrap: true, cell: snapshotCell },
					{ label: m.backup_col_tags(), wrap: true, cell: tagsCell },
					{ label: m.backup_col_paths(), hideBelow: 'lg', wrap: true, cell: pathsCell },
					{
						label: m.backup_col_size(),
						hideBelow: 'sm',
						text: (s: SnapshotView) => (s.bytes === null ? '-' : formatBytes(s.bytes))
					}
				]}
			>
				{#snippet actions(s: SnapshotView)}
					{@const kind = snapshotKind(s.tags)}
					{@const dbName = kind.kind === 'db' ? names[kind.id] : undefined}
					<RowMenu label={m.backup_snapshot_menu({ id: s.shortId })}>
						{#if kind.kind === 'files'}
							<RowMenuItem
								icon={FolderOpenIcon}
								label={m.backup_snapshot_restore()}
								onselect={() =>
									(active = {
										kind: 'restore',
										repo,
										snapshot: s.id,
										shortId: s.shortId,
										opened: s.opened
									})}
							/>
						{:else if kind.kind === 'docker' && s.whole}
							{@const whole = s.whole}
							<RowMenuItem
								icon={HistoryIcon}
								label={m.backup_snapshot_restore_docker()}
								href={whole.opened?.run
									? href(`/backups/restores/${whole.opened.run}?tab=docker`)
									: undefined}
								onselect={whole.opened?.run
									? undefined
									: () =>
											(active = {
												kind: 'restore',
												repo,
												snapshot: whole.id,
												shortId: whole.shortId,
												opened: null,
												docker: kind.name
											})}
							/>
						{:else if kind.kind === 'db' && dbName}
							<RowMenuItem
								icon={DatabaseIcon}
								label={m.backup_snapshot_pull()}
								onselect={() =>
									(active = {
										kind: 'pullDump',
										repo,
										snapshot: s.id,
										shortId: s.shortId,
										databaseId: kind.id,
										name: dbName,
										opened: s.opened
									})}
							/>
						{/if}

						{#if deletable}
							<RowMenuItem
								icon={Trash2Icon}
								label={m.backup_snapshot_delete()}
								danger
								onselect={() =>
									(active = {
										kind: 'deleteSnapshot',
										repo,
										snapshot: s.id,
										shortId: s.shortId,
										label: visibleTags(s.tags)
											.map((t) => tagLabel(t, names))
											.join(', '),
										time: formatDateTime(s.time)
									})}
							/>
						{/if}
					</RowMenu>
				{/snippet}
			</RecordTable>
			<ListPagination
				page={data.snapshotPages.page}
				pages={data.snapshotPages.pages}
				total={data.snapshotPages.total}
				href={(page: number) => listHref({ page })}
			/>
		{/if}
	{/if}
</SectionCard>
