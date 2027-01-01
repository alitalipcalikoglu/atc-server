<script lang="ts">
	import { archiveKind } from '#lib/shared/archive.js';
	// The file manager: breadcrumb, toolbar, listing and the dialogs. The menu's window shows it from
	// "/"; an app's Files tab shows it confined to the app directory (`data.root`) under its own
	// page (`base`) with prefixed form actions. With `start` it is embedded (a dialog on any page):
	// it fetches its own listing from /api/files/view, browses in place and posts to `/files`.
	import { onMount } from 'svelte';
	import { FileListing } from '#lib/file-listing.svelte.js';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import ArchiveRestoreIcon from '@lucide/svelte/icons/archive-restore';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import TerminalIcon from '@lucide/svelte/icons/terminal';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import FileIcon from '@lucide/svelte/icons/file';
	import FilePlusIcon from '@lucide/svelte/icons/file-plus';
	import FolderIcon from '@lucide/svelte/icons/folder';
	import FolderInputIcon from '@lucide/svelte/icons/folder-input';
	import FolderPlusIcon from '@lucide/svelte/icons/folder-plus';
	import LinkIcon from '@lucide/svelte/icons/link';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import SearchIcon from '@lucide/svelte/icons/search';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import { Button } from '#lib/components/ui/button/index.js';
	import PathCrumbs from '#lib/components/app/PathCrumbs.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import {
		PAGE_SIZE,
		type ActiveDialog,
		type FileJob,
		breadcrumbsFrom,
		downloadHref,
		filesHref,
		formatMode,
		relativeTime,
		type SortKey
	} from '#lib/files.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { FS_SORT_MAX } from '#lib/shared/fs-limits.js';
	import type { FsEntry } from '#lib/shared/agent/ops.js';
	import type { FileListData } from '#lib/server/host/files-view.js';
	import FileDialogs from './FileDialogs.svelte';
	import UploadDialog from './UploadDialog.svelte';
	import { type RefreshScope } from '#lib/refresh.js';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import FileEditorDialog from './FileEditorDialog.svelte';
	import { toast } from '#lib/toast.js';
	import { toolWindows } from '#lib/tool-windows.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		data: given,
		base = '/files',
		actionPrefix = '',
		scope,
		start,
		first,
		user = 'root'
	}: {
		/** The listing the page loaded; not needed when `start` is given. */
		data?: FileListData;
		/** Page data the refresh button fetches again. */
		scope?: RefreshScope;
		/** The page the listing lives on; query keys are appended to it. */
		base?: string;
		/** Prefix of the form action names on that page (`fs_` on an app page). */
		actionPrefix?: string;
		/** Embedded mode: the directory to open; the listing is fetched and browsed in place. */
		start?: string;
		/** Embedded: the first listing, when the window fetched it before it opened. */
		first?: FileListData;
		/** The account a terminal opened here runs as. */
		user?: string;
	} = $props();

	/** The file open in the editor window. */
	let editing = $state<string | null>(null);
	const openTerminal = () =>
		void toolWindows
			.openTerminal({ user, cwd: q.path })
			.catch(() => toast.error(m.tool_window_failed()));

	const listing = new FileListing({
		page: () => given,
		scope: () => scope,
		// fixed when the manager mounts
		// svelte-ignore state_referenced_locally
		...{ base, start, first }
	});
	const { embedded } = listing;
	const data = $derived(listing.data);

	const q = $derived(data.query);
	const listPath = (path: string, opts: Partial<Omit<typeof q, 'path'>> = {}) =>
		filesHref(path, { ...q, ...opts }, base);

	let active = $state<ActiveDialog>(null);
	let uploading = $state(false);
	let jobId = $state<string | null>(null);
	let jobKind = $state<FileJob>('extract');
	const jobTitles: Record<FileJob, () => string> = {
		extract: m.files_job_extract_title,
		compress: m.files_job_compress_title,
		copy: m.files_job_copy_title,
		move: m.files_job_move_title,
		delete: m.jobkind_files_delete,
		perms: m.jobkind_files_perms
	};
	let selected = $state<string[]>([]);
	// relative times are told against the server's time of each listing (the browser's clock may be
	// off, and a time taken once on mount made files created later look as if in the future); the
	// server renders the absolute date
	let mounted = $state(false);
	const now = $derived(mounted ? Date.parse(data.serverNow) : null);
	onMount(() => {
		mounted = true;
		listing.open();
	});
	// embedded: a closed dialog, finished upload or job may have changed the listing
	let wasOpen = false;
	$effect(() => {
		const open = active !== null || uploading || jobId !== null;
		if (embedded && wasOpen && !open) void listing.changed();
		wasOpen = open;
	});

	const crumbs = $derived(breadcrumbsFrom(data.root, q.path));
	const selection = $derived(data.entries.filter((e) => selected.includes(e.path)));
	const allSelected = $derived(data.entries.length > 0 && selection.length === data.entries.length);
	const pages = $derived(Math.max(1, Math.ceil(data.total / PAGE_SIZE)));

	function toggle(path: string, on: boolean): void {
		selected = on ? [...selected, path] : selected.filter((p) => p !== path);
	}

	const typeLabel = (e: FsEntry): string =>
		e.type === 'dir'
			? m.files_type_dir()
			: e.type === 'file'
				? m.files_type_file()
				: e.type === 'symlink'
					? m.files_type_symlink()
					: m.files_type_other();
	const mtimeText = (iso: string): string =>
		now === null ? formatDateTime(iso) : relativeTime(iso, now);

	const sortPath = (key: SortKey): string =>
		listPath(q.path, {
			sort: key,
			order: q.sort === key && q.order === 'asc' ? 'desc' : 'asc',
			page: 1
		});
	const sorting = (key: SortKey) => ({
		active: q.sort === key,
		order: q.order,
		href: href(sortPath(key))
	});

	function startJob(kind: FileJob, id: string): void {
		jobKind = kind;
		jobId = id;
		selected = [];
	}

	type Entry = (typeof data.entries)[number];
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div
	class="contents"
	onclick={listing.intercept}
	data-testid="file-manager"
	data-embedded={embedded}
>
	{#if data.agentDown}
		<AgentDownAlert path={data.socketPath} />
	{:else}
		<PathCrumbs {crumbs} href={(path: string) => href(listPath(path))} />

		{#if listing.loading && !data.dir}
			<div role="status" aria-label={m.common_loading()}>
				<Skeleton class="h-[50vh] w-full" />
			</div>
		{:else if data.loadError}
			<FormError title={m.files_load_failed()} message={data.loadError.message} />
		{:else}
			<SectionCard
				title={m.files_list_title()}
				description={m.files_list_desc({ count: data.total })}
				layout="stack"
				class={embedded ? 'min-h-0 flex-1' : undefined}
				contentClass={embedded
					? 'min-h-0 flex-1 overflow-y-auto overscroll-contain *:shrink-0'
					: undefined}
				data-testid="files-list"
			>
				{#snippet tools()}
					<RefreshButton {scope} onrefresh={embedded ? () => listing.refresh() : undefined} />
					{#if data.dir}
						<HeaderIconButton
							label={m.files_open_terminal()}
							icon={TerminalIcon}
							onclick={openTerminal}
							testid="files-terminal"
						/>
					{/if}
				{/snippet}

				<div class="flex min-w-0 flex-wrap items-center gap-2">
					{#if data.dir}
						<Button class="tap" onclick={() => (uploading = true)}>
							<UploadIcon />{m.files_upload()}
						</Button>
						<Button variant="secondary" class="tap" onclick={() => (active = { kind: 'mkdir' })}>
							<FolderPlusIcon />{m.files_new_folder()}
						</Button>
						<Button variant="secondary" class="tap" onclick={() => (active = { kind: 'touch' })}>
							<FilePlusIcon />{m.files_new_file()}
						</Button>
						<Button variant="secondary" class="tap" onclick={() => (active = { kind: 'search' })}>
							<SearchIcon />{m.files_search()}
						</Button>
						{#if selection.length > 0}
							<Button
								variant="secondary"
								class="tap"
								data-testid="compress-selected"
								onclick={() => (active = { kind: 'compress' })}
							>
								<ArchiveIcon />{m.files_compress_selected({ count: selection.length })}
							</Button>
						{/if}
					{/if}
					<div class="sm:ml-auto">
						<SwitchField
							id="files-hidden"
							label={m.files_show_hidden()}
							checked={q.hidden}
							onchange={(on: boolean) =>
								listing.navigate(listPath(q.path, { hidden: on, page: 1 }))}
						/>
					</div>
				</div>
				{#if !data.sorted}
					<Muted role="status" data-testid="files-unsorted">
						{m.files_unsorted_note({ max: FS_SORT_MAX })}
					</Muted>
				{/if}
				{#if data.entries.length === 0}
					<EmptyState
						icon={FolderIcon}
						title={m.files_empty_title()}
						description={m.files_empty_desc()}
					/>
				{:else}
					{#snippet selectAll()}<Checkbox
							aria-label={m.files_select_all()}
							checked={allSelected}
							onCheckedChange={(v: boolean) =>
								(selected = v ? data.entries.map((e) => e.path) : [])}
						/>{/snippet}
					{#snippet select(e: Entry)}<Checkbox
							aria-label={m.files_select_row({ name: e.name })}
							checked={selected.includes(e.path)}
							onCheckedChange={(v: boolean) => toggle(e.path, v)}
						/>{/snippet}
					{#snippet entryName(e: Entry)}<svelte:element
							this={e.type === 'file' ? 'button' : 'a'}
							class="tap flex min-w-0 items-center gap-2 text-left hover:underline"
							{...e.type === 'file'
								? { type: 'button', onclick: () => (editing = e.path) }
								: { href: href(listPath(e.path, { page: 1 })) }}
						>
							{#if e.type === 'dir'}
								<FolderIcon class="size-4 shrink-0 text-primary" aria-label={typeLabel(e)} />
							{:else if e.type === 'symlink'}
								<LinkIcon class="size-4 shrink-0 text-muted-foreground" aria-label={typeLabel(e)} />
							{:else}
								<FileIcon class="size-4 shrink-0 text-muted-foreground" aria-label={typeLabel(e)} />
							{/if}
							<span class="min-w-0 wrap-anywhere">{e.name}</span>
						</svelte:element>
						<div class="text-xs text-muted-foreground sm:hidden">
							{mtimeText(e.mtime)}
						</div>{/snippet}
					<RecordTable
						label={m.files_table_label()}
						testid="files-table"
						items={data.entries}
						pageSize={Infinity}
						rowKey={(e: Entry) => e.path}
						row={(e: Entry) => ({
							'data-testid': 'file-row',
							'data-name': e.name,
							'data-type': e.type
						})}
						columns={[
							{ label: m.files_select_all(), head: selectAll, cell: select },
							{ label: m.files_col_name(), main: true, sort: sorting('name'), cell: entryName },
							{
								label: m.files_col_size(),
								sort: sorting('size'),
								text: (e: Entry) => (e.type === 'dir' ? '' : formatBytes(e.size))
							},
							{
								label: m.files_col_modified(),
								hideBelow: 'sm',
								sort: sorting('mtime'),
								title: (e: Entry) => formatDateTime(e.mtime),
								text: (e: Entry) => mtimeText(e.mtime)
							},
							{
								label: m.files_col_owner(),
								hideBelow: 'lg',
								text: (e: Entry) => `${e.user}:${e.group}`
							},
							{
								label: m.files_col_mode(),
								hideBelow: 'lg',
								mono: true,
								text: (e: Entry) => formatMode(e.mode)
							}
						]}
					>
						{#snippet actions(e: Entry)}
							{#if e.type === 'file'}
								<Button
									href={downloadHref(e.path)}
									variant="ghost"
									size="icon"
									class="tap"
									aria-label={m.files_download_named({ name: e.name })}
								>
									<DownloadIcon />
								</Button>
							{/if}
							<RowMenu label={m.files_row_menu({ name: e.name })}>
								<RowMenuItem
									icon={PencilIcon}
									label={m.files_rename()}
									onselect={() => (active = { kind: 'rename', entry: e })}
								/>
								<RowMenuItem
									icon={CopyIcon}
									label={m.files_copy()}
									onselect={() => (active = { kind: 'copy', entry: e })}
								/>
								<RowMenuItem
									icon={FolderInputIcon}
									label={m.files_move()}
									onselect={() => (active = { kind: 'move', entry: e })}
								/>
								<RowMenuItem
									icon={ShieldIcon}
									label={m.files_perms()}
									onselect={() => (active = { kind: 'perms', entry: e })}
								/>
								{#if e.type === 'file' && archiveKind(e.name)}
									<RowMenuItem
										icon={ArchiveRestoreIcon}
										label={m.files_extract()}
										onselect={() => (active = { kind: 'extract', entry: e })}
									/>
								{/if}

								<RowMenuItem
									icon={Trash2Icon}
									label={m.files_delete()}
									danger
									onselect={() => (active = { kind: 'delete', entry: e })}
								/>
							</RowMenu>
						{/snippet}
					</RecordTable>
					{#if pages > 1}
						<nav
							class="flex flex-wrap items-center justify-between gap-2"
							aria-label={m.files_pages()}
						>
							<Muted as="span">
								{m.files_page_of({ page: q.page, pages })}
							</Muted>
							<div class="flex gap-2">
								{#if q.page > 1}
									<Button
										href={href(listPath(q.path, { page: q.page - 1 }))}
										variant="secondary"
										class="tap"
									>
										{m.files_page_prev()}
									</Button>
								{/if}
								{#if q.page < pages}
									<Button
										href={href(listPath(q.path, { page: q.page + 1 }))}
										variant="secondary"
										class="tap"
									>
										{m.files_page_next()}
									</Button>
								{/if}
							</div>
						</nav>
					{/if}
				{/if}
			</SectionCard>
		{/if}
	{/if}
</div>

{#if data.dir}
	<UploadDialog
		bind:open={uploading}
		dir={q.path}
		ondone={embedded ? () => listing.changed() : undefined}
	/>
	<FileDialogs
		bind:active
		dir={q.path}
		{selection}
		onjob={startJob}
		{actionPrefix}
		actionBase={embedded ? base : undefined}
		onopen={(path: string, type: string) =>
			type === 'dir' ? listing.navigate(listPath(path, { page: 1 })) : (editing = path)}
	/>
	<JobDialog bind:jobId title={jobTitles[jobKind]()} leads={!embedded} />
{/if}

<FileEditorDialog bind:path={editing} onsaved={() => void listing.changed()} />
