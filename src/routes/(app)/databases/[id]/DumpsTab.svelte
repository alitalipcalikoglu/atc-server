<script lang="ts">
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import { resolve } from '$app/paths';
	import { toast } from '#lib/toast.js';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import CopyPlusIcon from '@lucide/svelte/icons/copy-plus';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { act } from '#lib/action-url.js';
	import {
		dumpTone,
		ENGINES,
		imageVersion,
		UPLOAD_EXTENSIONS,
		type DatabaseSummary
	} from '#lib/databases.js';
	import DumpUploadDialog from './DumpUploadDialog.svelte';
	import EngineVersionField from '../EngineVersionField.svelte';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { dialogsOf } from '#lib/dialogs.js';

	type Dump = {
		id: number;
		size: number;
		status: string;
		error: string | null;
		createdAt: string;
		file: string;
	};
	let {
		database,
		dumps,
		total
	}: { database: DatabaseSummary; dumps: readonly Dump[]; total: number } = $props();

	type Active = null | { kind: 'dump' } | { kind: 'restore' | 'restoreNew' | 'delete'; dump: Dump };
	let active = $state<Active>(null);
	/** The restore window: load without saving what is there first. */
	let unsaved = $state<'yes'[]>([]);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.db_job_dump());
	let uploadOpen = $state(false);

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	const statusLabels: Record<string, () => string> = {
		running: m.db_dump_running,
		ok: m.db_dump_ok,
		failed: m.db_dump_failed
	};
</script>

{#snippet dumpCell(d: Dump)}
	<span class="font-medium">{formatDateTime(d.createdAt)}</span>
	<span class="font-mono text-sm break-all text-muted-foreground">{d.file}</span>
	<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
		<StatusBadge tone={dumpTone(d.status)} text={(statusLabels[d.status] ?? m.db_dump_running)()} />
		<span class="text-sm text-muted-foreground sm:hidden">
			{formatBytes(d.size)}
		</span>
	</div>
	{#if d.error}
		<span class="text-sm break-words text-destructive">{d.error}</span>
	{/if}
{/snippet}

<SectionCard title={m.db_dumps_title()} description={m.db_dumps_desc()} layout="stack">
	{#snippet tools()}
		<RefreshButton scope="database" />
	{/snippet}

	<div class="flex flex-wrap gap-2">
		<Button class="tap" onclick={() => (active = { kind: 'dump' })}>{m.db_dump()}</Button>
		<Button variant="secondary" class="tap" onclick={() => (uploadOpen = true)}>
			<UploadIcon />{m.db_upload()}
		</Button>
	</div>
	<RecordTable
		label={m.db_dumps_table()}
		testid="dumps-table"
		items={dumps}
		empty={{
			icon: ArchiveIcon,
			title: m.db_dumps_empty_title(),
			description: m.db_dumps_empty_desc()
		}}
		rowKey={(d: Dump) => d.id}
		row={(d: Dump) => ({ 'data-testid': 'dump-row', 'data-id': d.id, 'data-status': d.status })}
		columns={[
			{ label: m.db_col_dump(), main: true, cell: dumpCell },
			{ label: m.db_col_size(), hideBelow: 'sm', text: (d: Dump) => formatBytes(d.size) }
		]}
	>
		{#snippet actions(d: Dump)}
			<RowMenu label={m.db_dump_row_menu({ file: d.file })}>
				{#if d.status === 'ok'}
					<RowMenuItem
						icon={DownloadIcon}
						label={m.db_dump_download()}
						href={resolve('/api/databases/[id]/dumps/[dumpId]', {
							id: database.id,
							dumpId: String(d.id)
						})}
						download={d.file}
					/>
					<RowMenuItem
						icon={HistoryIcon}
						label={m.db_restore()}
						onselect={() => (active = { kind: 'restore', dump: d })}
					/>
					<RowMenuItem
						icon={CopyPlusIcon}
						label={m.db_restore_new()}
						onselect={() => (active = { kind: 'restoreNew', dump: d })}
					/>
				{/if}
				{#if d.status !== 'running'}
					<RowMenuItem
						icon={Trash2Icon}
						label={m.db_dump_delete()}
						danger
						onselect={() => (active = { kind: 'delete', dump: d })}
					/>
				{/if}
			</RowMenu>
		{/snippet}
	</RecordTable>
	{#if total > dumps.length}
		<Muted data-testid="dumps-capped">
			{m.db_dumps_capped({ total, shown: dumps.length })}
		</Muted>
	{/if}
</SectionCard>

{#if active?.kind === 'dump'}
	<FormDialog
		bind:open={dialogs.dump.open}
		title={m.db_dump_title({ name: database.name })}
		description={m.db_dump_desc()}
		action={act('dump')}
		fields={{ id: database.id }}
		submitLabel={m.db_dump_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			jobTitle = m.db_job_dump();
			jobId = String(data.jobId);
		}}
	/>
{:else if active?.kind === 'restore'}
	{@const dump = active.dump}
	<FormDialog
		bind:open={dialogs.restore.open}
		danger
		title={m.db_restore_title({ name: database.name })}
		description={ENGINES[database.engine].hasUsers
			? m.db_restore_desc({ date: formatDateTime(dump.createdAt), name: database.name })
			: m.db_restore_desc_kv({ date: formatDateTime(dump.createdAt), name: database.name })}
		action={act('restore')}
		fields={{ id: database.id, dumpId: String(dump.id) }}
		submitLabel={m.db_restore_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			jobTitle = m.db_job_restore();
			jobId = String(data.jobId);
		}}
	>
		{#if ENGINES[database.engine].hasUsers}
			<CheckboxList
				id="restore-unsaved"
				name="unsaved"
				options={[{ value: 'yes', label: m.db_restore_unsaved() }]}
				bind:selected={unsaved}
			/>
			<Muted>{m.db_restore_unsaved_help()}</Muted>
		{/if}
	</FormDialog>
{:else if active?.kind === 'restoreNew'}
	{@const dump = active.dump}
	<FormDialog
		bind:open={dialogs.restoreNew.open}
		title={m.db_restore_new_title()}
		description={m.db_restore_new_desc({
			date: formatDateTime(dump.createdAt),
			name: database.name
		})}
		action={act('restoreNew')}
		fields={{ id: database.id, dumpId: String(dump.id) }}
		submitLabel={m.db_restore_new_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			jobTitle = m.db_job_restore();
			jobId = String(data.jobId);
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="restore-new-name"
				name="name"
				label={m.db_field_name()}
				value={m.db_restore_new_name({ name: database.name })}
				maxlength={80}
				required
				error={errors.name}
			/>
			<EngineVersionField
				id="restore-new-version"
				engine={database.engine}
				initial={imageVersion(database.image)}
				help={m.db_restore_new_version_help()}
				error={errors.version}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'delete'}
	{@const dump = active.dump}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.db_dump_delete_title()}
		description={m.db_dump_delete_desc({ file: dump.file, size: formatBytes(dump.size) })}
		action={act('deleteDump')}
		fields={{ id: database.id, dumpId: String(dump.id) }}
		submitLabel={m.db_dump_delete_submit()}
		onsuccess={() => toast.success(m.db_dump_delete_done())}
	/>
{/if}

<JobDialog bind:jobId title={jobTitle} />
<DumpUploadDialog
	bind:open={uploadOpen}
	databaseId={database.id}
	extensions={UPLOAD_EXTENSIONS[database.engine]}
/>
