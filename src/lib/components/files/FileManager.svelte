<script lang="ts">
	// The file manager: breadcrumb, toolbar, listing and the dialogs. The Files page shows it from
	// "/"; an app's Files tab shows it confined to the app directory (`data.root`) under its own
	// page (`base`) with prefixed form actions. With `start` it is embedded (a dialog on any page):
	// it fetches its own listing from /api/files/view, browses in place and posts to the Files page.
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import ArchiveRestoreIcon from '@lucide/svelte/icons/archive-restore';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import TerminalIcon from '@lucide/svelte/icons/terminal';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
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
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import SortHead from '#lib/components/app/SortHead.svelte';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import {
		PAGE_SIZE,
		type ActiveDialog,
		archiveKind,
		breadcrumbsFrom,
		downloadHref,
		editHref,
		filesHref,
		formatMode,
		relativeTime,
		type SortKey
	} from '#lib/files.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { FsEntry } from '#lib/shared/agent/ops.js';
	import type { FileListData } from '#lib/server/files-view.js';
	import FileDialogs from './FileDialogs.svelte';
	import UploadDialog from './UploadDialog.svelte';
	import type { RefreshScope } from '#lib/refresh.js';

	let {
		data: given,
		base = '/files',
		actionPrefix = '',
		scope,
		start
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
	} = $props();

	// the mode is fixed when the manager mounts
	// svelte-ignore state_referenced_locally
	const embedded = start !== undefined;
	const placeholder = (path: string): FileListData => ({
		query: { path, hidden: false, sort: 'name', order: 'asc', page: 1 },
		root: '/',
		socketPath: '',
		agentDown: false,
		loadError: null,
		dir: null,
		total: 0,
		entries: []
	});
	let view = $state<FileListData | null>(null);
	let loading = $state(false);
	let search = '';
	const data = $derived(embedded ? (view ?? placeholder(start ?? '/')) : given!);

	async function load(nextSearch: string): Promise<void> {
		search = nextSearch;
		loading = true;
		try {
			const res = await fetch(`/api/files/view${nextSearch}`);
			if (!res.ok) throw new Error(String(res.status));
			const got = (await res.json()) as FileListData;
			if (search === nextSearch) view = got;
		} catch {
			if (search === nextSearch)
				view = { ...placeholder(start ?? '/'), loadError: { code: 'fetch', message: '' } };
		} finally {
			if (search === nextSearch) loading = false;
		}
	}
	const reload = () => load(search);
	const searchOf = (path: string): string => {
		const i = path.indexOf('?');
		return i >= 0 ? path.slice(i) : '';
	};
	/** A listing link is followed in place when embedded, as a page navigation otherwise. */
	function navigate(path: string): void {
		if (embedded) void load(searchOf(path));
		else void goto(href(path));
	}
	// embedded: clicks on listing links (breadcrumb, folders, sort, pager) browse in place; the
	// editor and download links still leave the page
	function intercept(e: MouseEvent): void {
		if (!embedded || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
		const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
		if (!a) return;
		const url = new URL(a.href, location.origin);
		if (url.pathname !== new URL(href(base), location.origin).pathname) return;
		e.preventDefault();
		void load(url.search);
	}

	const q = $derived(data.query);
	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);
	const listPath = (path: string, opts: Partial<Omit<typeof q, 'path'>> = {}) =>
		filesHref(path, { ...q, ...opts }, base);
	// an editor opened from an embedded manager returns to this listing, not to the Files page
	const editPath = (path: string) =>
		editHref(path, base === '/files' ? undefined : listPath(q.path));

	let active = $state<ActiveDialog>(null);
	let uploading = $state(false);
	let jobId = $state<string | null>(null);
	let jobKind = $state<'extract' | 'compress'>('extract');
	let selected = $state<string[]>([]);
	// relative times need the browser clock; the server renders the absolute date
	let now = $state<number | null>(null);
	onMount(() => {
		now = Date.now();
		if (embedded) void load(searchOf(filesHref(start ?? '/', {}, base)));
	});
	// embedded: a closed dialog, finished upload or job may have changed the listing
	let wasOpen = false;
	$effect(() => {
		const open = active !== null || uploading || jobId !== null;
		if (embedded && wasOpen && !open) void reload();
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
	const openPath = (e: FsEntry): string =>
		e.type === 'file' ? editPath(e.path) : listPath(e.path, { page: 1 });
	const mtimeText = (iso: string): string =>
		now === null ? formatDateTime(iso) : relativeTime(iso, now);

	const columns: { key: SortKey; label: () => string }[] = [
		{ key: 'name', label: m.files_col_name },
		{ key: 'size', label: m.files_col_size },
		{ key: 'mtime', label: m.files_col_modified }
	];
	const sortPath = (key: SortKey): string =>
		listPath(q.path, {
			sort: key,
			order: q.sort === key && q.order === 'asc' ? 'desc' : 'asc',
			page: 1
		});

	function startJob(kind: 'extract' | 'compress', id: string): void {
		jobKind = kind;
		jobId = id;
		selected = [];
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="contents" onclick={intercept} data-testid="file-manager" data-embedded={embedded}>
	{#if data.agentDown}
		<AgentDownAlert path={data.socketPath} />
	{:else}
		<Breadcrumb.Root>
			<Breadcrumb.List>
				{#each crumbs as crumb, i (crumb.path)}
					{#if i > 0}<Breadcrumb.Separator />{/if}
					<Breadcrumb.Item>
						{#if i === crumbs.length - 1}
							<Breadcrumb.Page class="tap inline-flex items-center break-all">
								{crumb.name}
							</Breadcrumb.Page>
						{:else}
							<Breadcrumb.Link
								class="tap inline-flex items-center break-all"
								href={href(listPath(crumb.path))}
							>
								{crumb.name}
							</Breadcrumb.Link>
						{/if}
					</Breadcrumb.Item>
				{/each}
			</Breadcrumb.List>
		</Breadcrumb.Root>

		{#if loading && !data.dir}
			<p class="text-sm text-muted-foreground" role="status">{m.common_loading()}…</p>
		{:else if data.loadError}
			<FormError title={m.files_load_failed()} message={data.loadError.message} />
		{:else}
			<Card.Root>
				<Card.Header>
					<Card.Title><h2>{m.files_list_title()}</h2></Card.Title>
					<Card.Description>
						{m.files_list_desc({ count: data.total })}
					</Card.Description>
					<Card.Action class="flex items-center gap-2">
						<RefreshButton {scope} onrefresh={embedded ? reload : undefined} />
						{#if data.dir}
							<HeaderIconButton
								label={m.files_open_terminal()}
								icon={TerminalIcon}
								href={href(`/terminal?cwd=${encodeURIComponent(q.path)}`)}
								reload
								testid="files-terminal"
							/>
						{/if}
					</Card.Action>
				</Card.Header>
				<Card.Content class="flex flex-col gap-4">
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
						<div class="flex min-h-9 items-center gap-2 sm:ml-auto">
							<Switch
								id="files-hidden"
								checked={q.hidden}
								onCheckedChange={(v: boolean) => navigate(listPath(q.path, { hidden: v, page: 1 }))}
							/>
							<Label for="files-hidden">{m.files_show_hidden()}</Label>
						</div>
					</div>
					{#if data.entries.length === 0}
						<EmptyState
							icon={FolderIcon}
							title={m.files_empty_title()}
							description={m.files_empty_desc()}
						/>
					{:else}
						<Table.Root aria-label={m.files_table_label()} data-testid="files-table">
							<Table.Header>
								<Table.Row>
									<Table.Head class="w-10">
										<Checkbox
											aria-label={m.files_select_all()}
											checked={allSelected}
											onCheckedChange={(v: boolean) =>
												(selected = v ? data.entries.map((e) => e.path) : [])}
										/>
									</Table.Head>
									{#each columns as col (col.key)}
										<SortHead
											label={col.label()}
											active={q.sort === col.key}
											order={q.order}
											href={href(sortPath(col.key))}
											class={col.key === 'mtime' ? 'hidden sm:table-cell' : ''}
										/>
									{/each}
									<Table.Head class="hidden lg:table-cell">{m.files_col_owner()}</Table.Head>
									<Table.Head class="hidden lg:table-cell">{m.files_col_mode()}</Table.Head>
									<Table.Head class="text-right">
										<span class="sr-only">{m.files_col_actions()}</span>
									</Table.Head>
								</Table.Row>
							</Table.Header>
							<Table.Body>
								{#each data.entries as e (e.path)}
									{@const kind = archiveKind(e.name)}
									<Table.Row data-testid="file-row" data-name={e.name} data-type={e.type}>
										<Table.Cell>
											<Checkbox
												aria-label={m.files_select_row({ name: e.name })}
												checked={selected.includes(e.path)}
												onCheckedChange={(v: boolean) => toggle(e.path, v)}
											/>
										</Table.Cell>
										<Table.Cell class="min-w-0">
											<a
												class="tap flex min-w-0 items-center gap-2 hover:underline"
												href={href(openPath(e))}
											>
												{#if e.type === 'dir'}
													<FolderIcon
														class="size-4 shrink-0 text-primary"
														aria-label={typeLabel(e)}
													/>
												{:else if e.type === 'symlink'}
													<LinkIcon
														class="size-4 shrink-0 text-muted-foreground"
														aria-label={typeLabel(e)}
													/>
												{:else}
													<FileIcon
														class="size-4 shrink-0 text-muted-foreground"
														aria-label={typeLabel(e)}
													/>
												{/if}
												<span class="min-w-0 break-all">{e.name}</span>
											</a>
											<div class="text-xs text-muted-foreground sm:hidden">
												{mtimeText(e.mtime)}
											</div>
										</Table.Cell>
										<Table.Cell class="whitespace-nowrap">
											{e.type === 'dir' ? '' : formatBytes(e.size)}
										</Table.Cell>
										<Table.Cell
											class="hidden whitespace-nowrap sm:table-cell"
											title={formatDateTime(e.mtime)}
										>
											{mtimeText(e.mtime)}
										</Table.Cell>
										<Table.Cell class="hidden whitespace-nowrap lg:table-cell">
											{e.user}:{e.group}
										</Table.Cell>
										<Table.Cell class="hidden font-mono text-xs whitespace-nowrap lg:table-cell">
											{formatMode(e.mode)}
										</Table.Cell>
										<Table.Cell class="text-right whitespace-nowrap">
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
											<DropdownMenu.Root>
												<DropdownMenu.Trigger>
													{#snippet child({ props })}
														<Button
															{...props}
															variant="outline"
															size="icon"
															class="tap"
															aria-label={m.files_row_menu({ name: e.name })}
														>
															<EllipsisIcon />
														</Button>
													{/snippet}
												</DropdownMenu.Trigger>
												<DropdownMenu.Content align="end">
													<DropdownMenu.Item
														class="tap"
														onSelect={() => (active = { kind: 'rename', entry: e })}
													>
														<PencilIcon />{m.files_rename()}
													</DropdownMenu.Item>
													<DropdownMenu.Item
														class="tap"
														onSelect={() => (active = { kind: 'copy', entry: e })}
													>
														<CopyIcon />{m.files_copy()}
													</DropdownMenu.Item>
													<DropdownMenu.Item
														class="tap"
														onSelect={() => (active = { kind: 'move', entry: e })}
													>
														<FolderInputIcon />{m.files_move()}
													</DropdownMenu.Item>
													<DropdownMenu.Item
														class="tap"
														onSelect={() => (active = { kind: 'perms', entry: e })}
													>
														<ShieldIcon />{m.files_perms()}
													</DropdownMenu.Item>
													{#if e.type === 'file' && kind}
														<DropdownMenu.Item
															class="tap"
															onSelect={() => (active = { kind: 'extract', entry: e })}
														>
															<ArchiveRestoreIcon />{m.files_extract()}
														</DropdownMenu.Item>
													{/if}
													<DropdownMenu.Separator />
													<DropdownMenu.Item
														class="tap"
														variant="destructive"
														onSelect={() => (active = { kind: 'delete', entry: e })}
													>
														<Trash2Icon />{m.files_delete()}
													</DropdownMenu.Item>
												</DropdownMenu.Content>
											</DropdownMenu.Root>
										</Table.Cell>
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
						{#if pages > 1}
							<nav
								class="flex flex-wrap items-center justify-between gap-2"
								aria-label={m.files_pages()}
							>
								<span class="text-sm text-muted-foreground">
									{m.files_page_of({ page: q.page, pages })}
								</span>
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
				</Card.Content>
			</Card.Root>
		{/if}
	{/if}
</div>

{#if data.dir}
	<UploadDialog bind:open={uploading} dir={q.path} />
	<FileDialogs
		bind:active
		dir={q.path}
		{selection}
		onjob={startJob}
		{actionPrefix}
		actionBase={embedded ? base : undefined}
	/>
	<JobDialog
		bind:jobId
		title={jobKind === 'extract' ? m.files_job_extract_title() : m.files_job_compress_title()}
	/>
{/if}
