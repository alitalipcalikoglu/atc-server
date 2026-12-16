<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { dumpTone, ENGINES, UPLOAD_EXTENSIONS, type DatabaseSummary } from '#lib/databases.js';
	import DumpUploadDialog from './DumpUploadDialog.svelte';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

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

	type Active = null | { kind: 'dump' } | { kind: 'restore' | 'delete'; dump: Dump };
	let active = $state<Active>(null);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.db_job_dump());
	let uploadOpen = $state(false);

	const act = (name: string): string => actionUrl(page.url.search, name);
	const shown = (kind: 'dump' | 'restore' | 'delete') => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = { dump: shown('dump'), restore: shown('restore'), delete: shown('delete') };
	const statusLabels: Record<string, () => string> = {
		running: m.db_dump_running,
		ok: m.db_dump_ok,
		failed: m.db_dump_failed
	};
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.db_dumps_title()}</h2></Card.Title>
		<Card.Description>{m.db_dumps_desc()}</Card.Description>
		<Card.Action><RefreshButton scope="database" /></Card.Action>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		<div class="flex flex-wrap gap-2">
			<Button class="tap" onclick={() => (active = { kind: 'dump' })}>{m.db_dump()}</Button>
			<Button variant="secondary" class="tap" onclick={() => (uploadOpen = true)}>
				<UploadIcon />{m.db_upload()}
			</Button>
		</div>
		{#if dumps.length === 0}
			<EmptyState
				icon={ArchiveIcon}
				title={m.db_dumps_empty_title()}
				description={m.db_dumps_empty_desc()}
			/>
		{:else}
			<Table.Root aria-label={m.db_dumps_table()} data-testid="dumps-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.db_col_dump()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.db_col_size()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each dumps as d (d.id)}
						<Table.Row data-testid="dump-row" data-id={d.id} data-status={d.status}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									<span class="font-medium">{formatDateTime(d.createdAt)}</span>
									<span class="font-mono text-sm break-all text-muted-foreground">{d.file}</span>
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
										<StatusBadge
											tone={dumpTone(d.status)}
											text={(statusLabels[d.status] ?? m.db_dump_running)()}
										/>
										<span class="text-sm text-muted-foreground sm:hidden">
											{formatBytes(d.size)}
										</span>
									</div>
									{#if d.error}
										<span class="text-sm break-words text-destructive">{d.error}</span>
									{/if}
								</div>
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap sm:table-cell">
								{formatBytes(d.size)}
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
												aria-label={m.db_dump_row_menu({ file: d.file })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										{#if d.status === 'ok'}
											<DropdownMenu.Item class="tap">
												{#snippet child({ props })}
													<a
														{...props}
														href={resolve('/api/databases/[id]/dumps/[dumpId]', {
															id: database.id,
															dumpId: String(d.id)
														})}
														download={d.file}
														data-sveltekit-reload
													>
														<DownloadIcon />{m.db_dump_download()}
													</a>
												{/snippet}
											</DropdownMenu.Item>
											<DropdownMenu.Item
												class="tap"
												onSelect={() => (active = { kind: 'restore', dump: d })}
											>
												<HistoryIcon />{m.db_restore()}
											</DropdownMenu.Item>
										{/if}
										{#if d.status !== 'running'}
											<DropdownMenu.Separator />
											<DropdownMenu.Item
												class="tap"
												variant="destructive"
												onSelect={() => (active = { kind: 'delete', dump: d })}
											>
												<Trash2Icon />{m.db_dump_delete()}
											</DropdownMenu.Item>
										{/if}
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
			{#if total > dumps.length}
				<p class="text-sm text-muted-foreground" data-testid="dumps-capped">
					{m.db_dumps_capped({ total, shown: dumps.length })}
				</p>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>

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
	/>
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
