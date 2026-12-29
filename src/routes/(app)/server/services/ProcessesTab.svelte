<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import { formatBytes, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { defaultOrder, shortCommand, type ProcessSort, type SortOrder } from '#lib/processes.js';
	import type { ProcessRow } from '#lib/server/host/system.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let {
		processes,
		sort,
		order,
		limit
	}: {
		processes: readonly ProcessRow[];
		sort: ProcessSort;
		order: SortOrder;
		limit: number;
	} = $props();

	let query = $state(addressQuery());

	let error = $state<string | null>(null);
	/** The row whose full command line is open in the dialog. */
	let shown = $state<ProcessRow | null>(null);
	/** The kill picked from a row menu, waiting for its confirm. */
	let pending = $state<{ row: ProcessRow; signal: 'TERM' | 'KILL' } | null>(null);
	let confirmOpen = $state(false);

	// Clicking the active column flips the order; another column starts with its natural order.
	const sortHref = (key: ProcessSort): string =>
		`?tab=services&view=processes&sort=${key}&order=${
			key === sort ? (order === 'asc' ? 'desc' : 'asc') : defaultOrder(key)
		}`;
	const sorting = (key: ProcessSort) => ({ active: sort === key, order, href: sortHref(key) });
	const actionUrl = (verb: string): string =>
		`?tab=services&view=processes&sort=${sort}&order=${order}&/${verb}`;

	function ask(row: ProcessRow, signal: 'TERM' | 'KILL'): void {
		pending = { row, signal };
		confirmOpen = true;
	}

	function killed(): string | void {
		error = null;
		if (pending)
			return m.processes_kill_done({
				command: pending.row.command,
				pid: pending.row.pid,
				signal: pending.signal
			});
	}
</script>

{#snippet command(p: ProcessRow)}
	<button
		type="button"
		class="tap font-mono whitespace-nowrap hover:underline"
		title={m.processes_command_open()}
		data-testid="process-command-cell"
		onclick={() => (shown = p)}
	>
		{shortCommand(p.command)}
	</button>
{/snippet}

<FormError message={error ?? undefined} />

<SectionCard
	title={m.processes_title()}
	description={m.processes_description({ count: limit })}
	layout="stack"
>
	{#snippet tools()}
		<SearchField id="process-filter" label={m.processes_filter_label()} bind:value={query} />
		<RefreshButton scope="services" />
	{/snippet}

	<RecordTable
		label={m.processes_title()}
		items={processes}
		empty={{ title: m.processes_empty_title(), description: m.processes_empty_description() }}
		{query}
		match={(p: ProcessRow) => [p.pid, p.user, p.command]}
		rowKey={(p: ProcessRow) => p.pid}
		row={(p: ProcessRow) => ({ 'data-testid': 'process-row', 'data-command': p.command })}
		columns={[
			{ label: m.processes_col_pid(), sort: sorting('pid'), text: (p: ProcessRow) => p.pid },
			{
				label: m.processes_col_user(),
				sort: sorting('user'),
				hideBelow: 'md',
				text: (p: ProcessRow) => p.user
			},
			{
				label: m.processes_col_cpu(),
				sort: sorting('cpu'),
				right: true,
				text: (p: ProcessRow) => formatPercent(p.cpuPct)
			},
			{
				label: m.processes_col_mem(),
				sort: sorting('mem'),
				hideBelow: 'sm',
				right: true,
				text: (p: ProcessRow) => formatPercent(p.memPct)
			},
			{
				label: m.processes_col_rss(),
				sort: sorting('rss'),
				hideBelow: 'md',
				right: true,
				text: (p: ProcessRow) => formatBytes(p.rssBytes)
			},
			{
				label: m.processes_col_elapsed(),
				sort: sorting('elapsed'),
				hideBelow: 'lg',
				text: (p: ProcessRow) => p.elapsed
			},
			{ label: m.processes_col_command(), sort: sorting('command'), cell: command }
		]}
	>
		{#snippet actions(p: ProcessRow)}
			<RowMenu label={m.processes_row_menu({ pid: p.pid })}>
				<RowMenuItem label={m.processes_kill()} onselect={() => ask(p, 'TERM')} />
				<RowMenuItem label={m.processes_kill_force()} danger onselect={() => ask(p, 'KILL')} />
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#if pending}
	{@const p = pending}
	<ConfirmForm
		bind:open={confirmOpen}
		trigger={false}
		action={actionUrl('kill')}
		fields={{ pid: String(p.row.pid), start: p.row.start ?? '', signal: p.signal }}
		label=""
		title={p.signal === 'TERM'
			? m.processes_kill_title({ command: p.row.command, pid: p.row.pid })
			: m.processes_kill_force_title({ command: p.row.command, pid: p.row.pid })}
		description={p.signal === 'TERM'
			? m.processes_kill_description()
			: m.processes_kill_force_description()}
		confirmLabel={p.signal === 'TERM'
			? m.processes_kill_confirm()
			: m.processes_kill_force_confirm()}
		done={killed}
		failed={(message: string) => (error = message)}
	/>
{/if}

<Dialog.Root
	bind:open={
		() => shown !== null,
		(v) => {
			if (!v) shown = null;
		}
	}
>
	<Dialog.Content class="sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>{m.processes_command_title({ pid: shown?.pid ?? 0 })}</Dialog.Title>
			<Dialog.Description>{m.processes_command_dialog_desc()}</Dialog.Description>
		</Dialog.Header>
		<pre
			class="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap"
			data-testid="process-command">{shown?.command}{shown?.args ? ` ${shown.args}` : ''}</pre>
	</Dialog.Content>
</Dialog.Root>
