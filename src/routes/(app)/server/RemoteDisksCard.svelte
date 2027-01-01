<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	// Folders of other machines and clouds mounted under /mnt: state, usage, add, edit, reconnect,
	// remove.
	import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlugIcon from '@lucide/svelte/icons/plug';
	import UnplugIcon from '@lucide/svelte/icons/unplug';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';

	import { diskKindLabels } from '#lib/remote-disk-labels.js';
	import type { RemoteDiskView } from '#lib/remote-disks.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import DiskUsage from '#lib/components/app/DiskUsage.svelte';
	import RemoteDiskDialog from '#lib/components/disk/RemoteDiskDialog.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import FilesDialog from '#lib/components/files/FilesDialog.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { disks }: { disks: RemoteDiskView[] } = $props();

	const tones: Record<RemoteDiskView['state'], Tone> = {
		connected: 'ok',
		unreachable: 'err',
		failing: 'err',
		connecting: 'warn',
		stopped: 'err',
		unknown: 'muted'
	};
	const states: Record<RemoteDiskView['state'], () => string> = {
		connected: m.rdisk_state_connected,
		unreachable: m.rdisk_state_unreachable,
		failing: m.rdisk_state_failing,
		connecting: m.rdisk_state_connecting,
		stopped: m.rdisk_state_stopped,
		unknown: m.rdisk_state_unknown
	};

	let formOpen = $state(false);
	let edited = $state<RemoteDiskView | null>(null);
	// a new key gives an empty form; after a failed attempt the same form comes back as it was typed
	let formKey = $state(0);
	let failedFor = $state<string | null>(null);
	let jobId = $state<string | null>(null);
	let jobName = $state('');
	let target = $state<RemoteDiskView | null>(null);
	let removeOpen = $state(false);
	let browsed = $state<RemoteDiskView | null>(null);
	let browseOpen = $state(false);
	const verbs = new RowActions();

	function openForm(disk: RemoteDiskView | null): void {
		if (failedFor !== (disk?.name ?? '')) formKey += 1;
		failedFor = null;
		edited = disk;
		formOpen = true;
	}
	const reconnect = (d: RemoteDiskView) =>
		verbs.run('diskReconnect', { name: d.name }, () => m.rdisk_reconnected({ name: d.name }), {
			key: d.name
		});
	const remove = async (name: string): Promise<void> => {
		await verbs.run('diskRemove', { name }, () => m.rdisk_removed({ name }));
	};
</script>

{#snippet diskCell(d: RemoteDiskView)}
	<RowTitle name={d.mount}>
		<span data-testid="remote-disk-state" data-state={d.state}>
			<StatusBadge
				tone={verbs.busy(d.name) ? 'warn' : tones[d.state]}
				text={verbs.busy(d.name) ? m.rdisk_state_connecting() : states[d.state]()}
			/>
		</span>
		{#if d.readOnly}<StatusBadge tone="muted" text={m.rdisk_readonly()} />{/if}
		{#if d.pending === null}
			<StatusBadge tone="warn" text={m.rdisk_pending_unknown()} />
		{:else if d.pending > 0}
			<StatusBadge tone="warn" text={m.rdisk_pending({ count: d.pending })} />
		{/if}
	</RowTitle>
	<div class="text-sm wrap-anywhere text-muted-foreground">
		{diskKindLabels[d.kind]()} · {d.target}
	</div>
	{#if d.state !== 'connected' && d.error}
		<div class="text-sm break-words text-destructive">{d.error}</div>
	{/if}
	{#if d.state === 'stopped' && d.retryAt !== undefined}
		<Muted>
			{d.retryAt === null
				? m.rdisk_no_retry()
				: m.rdisk_retry_at({ time: formatDateTime(d.retryAt) })}
		</Muted>
	{/if}
	<!-- the usage column is hidden on narrow screens -->
	{#if d.totalBytes !== null}
		<div class="mt-1.5 md:hidden">{@render usageCell(d)}</div>
	{/if}
{/snippet}

{#snippet usageCell(d: RemoteDiskView)}
	{#if d.totalBytes !== null && d.usedBytes !== null}
		<div class="md:min-w-56">
			<DiskUsage
				used={d.usedBytes}
				total={d.totalBytes}
				free={d.availableBytes ?? undefined}
				mount={d.mount}
			/>
		</div>
	{:else}
		<Muted as="span">{m.rdisk_usage_unknown()}</Muted>
	{/if}
{/snippet}

<SectionCard title={m.rdisk_title()} description={m.rdisk_desc()} data-testid="remote-disks">
	{#snippet tools()}
		<RefreshButton scope="server" />
		<AddButton label={m.rdisk_add()} onclick={() => openForm(null)} />
	{/snippet}

	<RecordTable
		label={m.rdisk_title()}
		items={disks}
		empty={{ icon: HardDriveIcon, title: m.rdisk_empty_title(), description: m.rdisk_empty_desc() }}
		rowKey={(d: RemoteDiskView) => d.name}
		row={(d: RemoteDiskView) => ({ 'data-testid': 'remote-disk', 'data-name': d.name })}
		columns={[
			{ label: m.disk_col_mount(), main: true, wrap: true, cell: diskCell },
			{ label: m.disk_col_used(), hideBelow: 'md', cell: usageCell }
		]}
	>
		{#snippet actions(d: RemoteDiskView)}
			<RowMenu label={m.sites_row_menu({ name: d.name })}>
				<RowMenuItem
					icon={FolderOpenIcon}
					label={m.apps_open()}
					onselect={() => {
						browsed = d;
						browseOpen = true;
					}}
				/>
				<RowMenuItem
					icon={PlugIcon}
					label={m.rdisk_reconnect()}
					onselect={() => void reconnect(d)}
				/>
				<RowMenuItem icon={PencilIcon} label={m.action_edit()} onselect={() => openForm(d)} />
				<RowMenuItem
					icon={UnplugIcon}
					label={m.rdisk_remove()}
					danger
					onselect={() => {
						target = d;
						removeOpen = true;
					}}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#key formKey}
	<RemoteDiskDialog
		bind:open={formOpen}
		disk={edited}
		onstarted={(id: string, name: string) => {
			jobName = name;
			jobId = id;
		}}
	/>
{/key}
<JobDialog
	bind:jobId
	title={m.jobkind_remotedisk({ name: jobName })}
	onend={(ok: boolean) => (failedFor = ok ? null : (edited?.name ?? ''))}
/>
<ConfirmButton
	trigger={false}
	label={m.rdisk_remove()}
	bind:open={removeOpen}
	title={m.rdisk_remove_title()}
	description={target?.pending === null
		? m.rdisk_remove_desc_unknown({ mount: target.mount })
		: (target?.pending ?? 0) > 0
			? m.rdisk_remove_desc_pending({ mount: target?.mount ?? '', count: target?.pending ?? 0 })
			: m.rdisk_remove_desc({ mount: target?.mount ?? '' })}
	confirmLabel={m.rdisk_remove_confirm()}
	onconfirm={() => (target ? remove(target.name) : undefined)}
/>

{#if browsed}
	<FilesDialog
		bind:open={browseOpen}
		title={browsed.name}
		path={browsed.mount}
		testid="disk-files-dialog"
		start={browsed.mount}
	/>
{/if}
