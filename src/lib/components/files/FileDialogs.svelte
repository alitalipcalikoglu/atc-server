<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import FolderField from '#lib/components/app/FolderField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import {
		ARCHIVE_FORMATS,
		type ActiveDialog,
		type FileJob,
		type DialogKind,
		archiveBase,
		baseName,
		editHref,
		filesHref,
		formatOctal,
		joinPath,
		parentPath,
		stripExtension,
		type ArchiveFormat
	} from '#lib/files.js';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { FsEntry } from '#lib/shared/agent/ops.js';
	import { href } from '#lib/href.js';

	type Data = Record<string, unknown>;
	type SearchResult = { path: string; type: string };

	let {
		active = $bindable(null),
		dir,
		selection,
		onjob,
		actionPrefix = '',
		actionBase
	}: {
		active: ActiveDialog;
		dir: string;
		/** Entries ticked in the list; the compress dialog archives these. */
		selection: readonly FsEntry[];
		onjob: (kind: FileJob, jobId: string) => void;
		/** Prefix of the form action names on the page that embeds the manager. */
		actionPrefix?: string;
		/** Embedded on another page: the page whose actions the forms post to (`/files`). */
		actionBase?: string;
	} = $props();

	// a copy next to its source needs another name; anywhere else it keeps its own
	const copyName = (e: FsEntry, dest: string): string =>
		dest === parentPath(e.path) ? `${e.name}-copy` : e.name;
	function pickCopyDest(e: FsEntry, dest: string): void {
		if (vals.name === copyName(e, vals.dest)) vals.name = copyName(e, dest);
		vals.dest = dest;
	}
	/** Quick work is a toast; what takes longer goes on in the job dialog. */
	function settled(kind: FileJob, data: Data, done: string): void {
		if (typeof data.jobId === 'string') onjob(kind, data.jobId);
		else toast.success(done);
	}

	const is = (kind: DialogKind): boolean => active?.kind === kind;
	const entry = $derived(active?.entry);
	const name = $derived(entry?.name ?? '');

	let vals = $state<{
		name: string;
		dest: string;
		query: string;
		mode: string;
		user: string;
		group: string;
		archiveName: string;
		format: ArchiveFormat;
	}>({
		name: '',
		dest: '',
		query: '',
		mode: '',
		user: '',
		group: '',
		archiveName: '',
		format: 'zip'
	});
	let results = $state.raw<SearchResult[] | null>(null);
	let truncated = $state(false);

	// every opening starts from the entry's current values
	$effect(() => {
		const a = active;
		if (!a) return;
		untrack(() => {
			const e = a.entry;
			results = null;
			truncated = false;
			vals.dest =
				(a.kind === 'move' || a.kind === 'copy') && e
					? parentPath(e.path)
					: e
						? joinPath(dir, archiveBase(e.name))
						: '';
			vals.name =
				a.kind === 'rename'
					? (e?.name ?? '')
					: a.kind === 'copy' && e
						? copyName(e, vals.dest)
						: '';
			vals.mode = e ? formatOctal(e.mode) : '';
			vals.user = e?.user ?? '';
			vals.group = e?.group ?? '';
			vals.query = '';
			vals.archiveName =
				selection.length === 1
					? archiveBase(stripExtension(selection[0].name))
					: baseName(dir) || 'archive';
			vals.format = 'zip';
		});
	});

	const shown = (kind: DialogKind) => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = {
		mkdir: shown('mkdir'),
		touch: shown('touch'),
		rename: shown('rename'),
		copy: shown('copy'),
		move: shown('move'),
		delete: shown('delete'),
		perms: shown('perms'),
		extract: shown('extract'),
		compress: shown('compress'),
		search: shown('search')
	};

	// the query stays in the action URL: the page reloads its data for the URL it ends up on
	const act = (name: string): string =>
		actionBase
			? `${actionBase}?/${actionPrefix}${name}`
			: `${page.url.search ? `${page.url.search}&` : '?'}/${actionPrefix}${name}`;
	const formats = ARCHIVE_FORMATS.map((f) => ({ value: f, label: f }));
</script>

{#if is('mkdir')}
	<FormDialog
		bind:open={dialogs.mkdir.open}
		title={m.files_mkdir_title()}
		description={m.files_mkdir_desc({ dir })}
		action={act('mkdir')}
		fields={{ dir }}
		submitLabel={m.files_mkdir_submit()}
		onsuccess={() => toast.success(m.files_mkdir_done({ name: vals.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="files-mkdir-name"
				name="name"
				label={m.files_name_label()}
				bind:value={vals.name}
				error={errors.name}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{/if}

{#if is('touch')}
	<FormDialog
		bind:open={dialogs.touch.open}
		title={m.files_touch_title()}
		description={m.files_touch_desc({ dir })}
		action={act('touch')}
		fields={{ dir }}
		submitLabel={m.files_touch_submit()}
		onsuccess={(data: Data) => {
			toast.success(m.files_touch_done({ name: vals.name }));
			void goto(href(editHref(String(data.path))));
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="files-touch-name"
				name="name"
				label={m.files_name_label()}
				bind:value={vals.name}
				error={errors.name}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{/if}

{#if is('rename') && entry}
	<FormDialog
		bind:open={dialogs.rename.open}
		title={m.files_rename_title({ name })}
		description={m.files_rename_desc()}
		action={act('rename')}
		fields={{ from: entry.path }}
		submitLabel={m.files_rename_submit()}
		onsuccess={() => toast.success(m.files_rename_done({ name, to: vals.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="files-rename-name"
				name="name"
				label={m.files_name_label()}
				bind:value={vals.name}
				error={errors.name}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{/if}

{#if is('copy') && entry}
	<FormDialog
		bind:open={dialogs.copy.open}
		title={m.files_copy_title({ name })}
		description={m.files_copy_desc()}
		action={act('copy')}
		fields={{ from: entry.path }}
		submitLabel={m.files_copy_submit()}
		onsuccess={(data: Data) => settled('copy', data, m.files_copy_done({ name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<FolderField
				id="files-copy-dest"
				name="dest"
				label={m.files_move_target()}
				help={m.files_dest_help()}
				value={vals.dest}
				error={errors.dest}
				onpick={(path: string) => pickCopyDest(entry, path)}
			/>
			<TextField
				id="files-copy-name"
				name="name"
				label={m.files_copy_name()}
				bind:value={vals.name}
				error={errors.name}
				required
			/>
		{/snippet}
	</FormDialog>
{/if}

{#if is('move') && entry}
	<FormDialog
		bind:open={dialogs.move.open}
		title={m.files_move_title({ name })}
		description={m.files_move_desc()}
		action={act('move')}
		fields={{ from: entry.path }}
		submitLabel={m.files_move_submit()}
		disabled={vals.dest === parentPath(entry.path)}
		onsuccess={(data: Data) => settled('move', data, m.files_move_done({ name, dest: vals.dest }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<FolderField
				id="files-move-dest"
				name="dest"
				label={m.files_move_target()}
				help={m.files_dest_help()}
				value={vals.dest}
				error={errors.dest}
				onpick={(path: string) => (vals.dest = path)}
			/>
		{/snippet}
	</FormDialog>
{/if}

{#if is('delete') && entry}
	<FormDialog
		danger
		bind:open={dialogs.delete.open}
		title={m.files_delete_title({ name })}
		description={entry.type === 'dir'
			? m.files_delete_dir_desc()
			: m.files_delete_file_desc({ size: formatBytes(entry.size) })}
		action={act('delete')}
		fields={{ path: entry.path, recursive: entry.type === 'dir' ? '1' : '0' }}
		submitLabel={m.files_delete_confirm()}
		onsuccess={(data: Data) => settled('delete', data, m.files_delete_done({ name }))}
	/>
{/if}

{#if is('perms') && entry}
	<FormDialog
		bind:open={dialogs.perms.open}
		title={m.files_perms_title({ name })}
		description={m.files_perms_desc()}
		action={act('perms')}
		fields={{
			path: entry.path,
			origMode: formatOctal(entry.mode),
			origUser: entry.user,
			origGroup: entry.group
		}}
		submitLabel={m.files_perms_submit()}
		onsuccess={(data: Data) => settled('perms', data, m.files_perms_done({ name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="files-perms-mode"
				name="mode"
				label={m.files_perms_mode()}
				help={m.files_perms_mode_help()}
				bind:value={vals.mode}
				error={errors.mode}
				inputmode="numeric"
				required
				autofocus
			/>
			<div class="grid gap-4 sm:grid-cols-2">
				<TextField
					id="files-perms-user"
					name="user"
					label={m.files_perms_user()}
					bind:value={vals.user}
					error={errors.user}
					required
				/>
				<TextField
					id="files-perms-group"
					name="group"
					label={m.files_perms_group()}
					bind:value={vals.group}
					error={errors.group}
					required
				/>
			</div>
			{#if entry.type === 'dir'}
				<div class="flex min-h-9 items-center gap-2">
					<Checkbox id="files-perms-recursive" name="recursive" value="1" />
					<Label for="files-perms-recursive">{m.files_perms_recursive()}</Label>
				</div>
			{/if}
		{/snippet}
	</FormDialog>
{/if}

{#if is('extract') && entry}
	<FormDialog
		bind:open={dialogs.extract.open}
		title={m.files_extract_title({ name })}
		description={m.files_extract_desc()}
		action={act('extract')}
		fields={{ archive: entry.path }}
		submitLabel={m.files_extract_submit()}
		onsuccess={(data: Data) => onjob('extract', String(data.jobId))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="files-extract-dest"
				name="dest"
				label={m.files_extract_dest()}
				bind:value={vals.dest}
				error={errors.dest}
				required
				autofocus
			/>
			<div class="flex min-h-9 items-center gap-2">
				<Checkbox id="files-extract-strip" name="stripTop" value="1" />
				<Label for="files-extract-strip">{m.files_extract_strip()}</Label>
			</div>
		{/snippet}
	</FormDialog>
{/if}

{#if is('compress')}
	<FormDialog
		bind:open={dialogs.compress.open}
		title={m.files_compress_title()}
		description={selection.length
			? m.files_compress_desc({ count: selection.length, dir })
			: m.files_compress_none()}
		action={act('compress')}
		fields={{ dir, paths: JSON.stringify(selection.map((e) => e.path)), format: vals.format }}
		submitLabel={m.files_compress_submit()}
		disabled={selection.length === 0}
		onsuccess={(data: Data) => onjob('compress', String(data.jobId))}
	>
		{#snippet children(errors: Record<string, string>)}
			{#if selection.length}
				<TextField
					id="files-compress-name"
					name="name"
					label={m.files_compress_name()}
					help={m.files_compress_name_help()}
					bind:value={vals.archiveName}
					error={errors.name}
					required
					autofocus
				/>
				<SegmentedControl
					value={vals.format}
					options={formats}
					label={m.files_compress_format()}
					onchange={(v: ArchiveFormat) => (vals.format = v)}
				/>
			{/if}
		{/snippet}
	</FormDialog>
{/if}

{#if is('search')}
	<FormDialog
		keepOpen
		bind:open={dialogs.search.open}
		title={m.files_search_title()}
		description={m.files_search_desc({ dir })}
		action={act('search')}
		fields={{ dir }}
		submitLabel={m.files_search_submit()}
		cancelLabel={m.job_close()}
		onsuccess={(data: Data) => {
			results = data.results as SearchResult[];
			truncated = Boolean(data.truncated);
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="files-search-query"
				name="query"
				label={m.files_search_query()}
				bind:value={vals.query}
				error={errors.query}
				required
				autofocus
			/>
			{#if results}
				<div class="grid min-w-0 gap-2" data-testid="search-results">
					<p class="text-sm text-muted-foreground" role="status">
						{results.length
							? m.files_search_count({ count: results.length })
							: m.files_search_none()}
					</p>
					{#if truncated}
						<p class="text-sm text-muted-foreground">{m.files_search_truncated()}</p>
					{/if}
					<ul class="max-h-64 min-w-0 overflow-auto">
						{#each results as r (r.path)}
							<li class="min-w-0">
								<a
									class="tap line-clamp-1 flex items-center font-mono text-sm break-all hover:underline"
									href={href(r.type === 'dir' ? filesHref(r.path) : editHref(r.path))}
									onclick={() => (active = null)}
								>
									{r.path}
								</a>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		{/snippet}
	</FormDialog>
{/if}
