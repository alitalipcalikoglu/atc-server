<script lang="ts">
	// What takes the main disk, biggest first, each with the page that cleans it. Measured on opening.
	import { untrack } from 'svelte';
	import DiskUsage from '#lib/components/app/DiskUsage.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { DISK_PAGES, type DiskPart, type DiskUse } from '#lib/disk-use.js';
	import { formatBytes } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import { track } from '#lib/loading.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	const labels: Record<DiskPart, () => string> = {
		docker: m.disk_use_docker,
		backups: m.disk_use_backups,
		restores: m.disk_use_restores,
		dumps: m.disk_use_dumps,
		apps: m.disk_use_apps,
		sites: m.disk_use_sites,
		stacks: m.disk_use_stacks,
		logs: m.disk_use_logs
	};
	type Row = { part: DiskPart | null; bytes: number | null };
	let use = $state.raw<DiskUse | null>(null);
	let failed = $state(false);

	async function load(): Promise<void> {
		failed = false;
		try {
			const res = await track(fetch('/api/disk-use'));
			if (!res.ok) throw new Error(String(res.status));
			use = (await res.json()) as DiskUse;
		} catch {
			// what an earlier look showed stays
			failed = use === null;
		}
	}
	$effect(() => {
		if (open) untrack(() => void load());
	});
</script>

{#snippet name(r: Row)}
	{#if r.part}
		<a
			class="inline-flex min-h-10 items-center underline underline-offset-4"
			href={href(DISK_PAGES[r.part])}
			onclick={() => (open = false)}
		>
			{labels[r.part]()}
		</a>
	{:else}
		{m.disk_use_other()}
	{/if}
{/snippet}

<ViewDialog
	bind:open
	title={m.disk_use_title()}
	description={m.disk_use_desc()}
	testid="disk-use-dialog"
>
	{#if use}
		{#if use.low}
			<Notice tone="warn" title={m.disk_use_low({ need: formatBytes(use.reserve) })} />
		{/if}
		<DiskUsage used={use.used} total={use.total} mount="/" />
		<RecordTable
			label={m.disk_use_title()}
			items={[...use.parts, { part: null, bytes: use.other }]}
			rowKey={(r: Row) => r.part ?? 'other'}
			row={(r: Row) => ({ 'data-part': r.part ?? 'other' })}
			columns={[
				{ label: m.maintenance_col_kind(), main: true, wrap: true, cell: name },
				{
					label: m.maintenance_col_size(),
					right: true,
					text: (r: Row) => (r.bytes === null ? m.disk_use_unknown() : formatBytes(r.bytes))
				}
			]}
			headless
		/>
	{:else if failed}
		<p class="text-sm text-destructive" role="alert">{m.disk_use_failed()}</p>
	{:else}
		<div
			class="flex flex-col gap-2"
			role="status"
			aria-busy="true"
			aria-label={m.disk_use_loading()}
		>
			{#each { length: 8 }, i (i)}<Skeleton class="h-10 w-full" />{/each}
		</div>
	{/if}
</ViewDialog>
