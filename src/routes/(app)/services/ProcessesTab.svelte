<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import { formatBytes, formatPercent } from '#lib/format.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { defaultOrder, shortCommand, type ProcessSort, type SortOrder } from '#lib/processes.js';
	import type { ProcessRow } from '#lib/server/system.js';
	import type { ActionOutcome } from '#lib/services.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';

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

	let query = $state('');
	const visible = $derived(processes.filter((p) => matchesQuery(query, p.pid, p.user, p.command)));

	let error = $state<string | null>(null);
	/** The row whose full command line is open in the dialog. */
	let shown = $state<ProcessRow | null>(null);
	/** The kill picked from a row menu, waiting for its confirm. */
	let pending = $state<{ row: ProcessRow; signal: 'TERM' | 'KILL' } | null>(null);
	let confirmOpen = $state(false);

	// Clicking the active column flips the order; another column starts with its natural order.
	const sortHref = (key: ProcessSort): string =>
		`?tab=processes&sort=${key}&order=${
			key === sort ? (order === 'asc' ? 'desc' : 'asc') : defaultOrder(key)
		}`;
	const sorting = (key: ProcessSort) => ({ active: sort === key, order, href: sortHref(key) });
	const actionUrl = (verb: string): string => `?tab=processes&sort=${sort}&order=${order}&/${verb}`;

	function ask(row: ProcessRow, signal: 'TERM' | 'KILL'): void {
		pending = { row, signal };
		confirmOpen = true;
	}

	function killed(result: ActionOutcome): void {
		const p = pending;
		if (!p) return;
		const data =
			result.type === 'success' ? (result.data as { ok?: boolean; error?: string }) : null;
		if (data?.ok) {
			error = null;
			toast.success(
				m.processes_kill_done({ command: p.row.command, pid: p.row.pid, signal: p.signal })
			);
		} else if (result.type !== 'redirect') {
			error = data?.error ?? m.services_error_invalid();
		}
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

<Card.Root>
	<ListHeader title={m.processes_title()} description={m.processes_description({ count: limit })}>
		<SearchField id="process-filter" label={m.processes_filter_label()} bind:value={query} />
		<RefreshButton scope="services" />
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		{#if processes.length === 0}
			<EmptyState title={m.processes_empty_title()} description={m.processes_empty_description()} />
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<RecordTable
				label={m.processes_title()}
				items={visible}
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
		{/if}
	</Card.Content>
</Card.Root>

{#if pending}
	{@const p = pending}
	<ConfirmForm
		bind:open={confirmOpen}
		trigger={false}
		action={actionUrl('kill')}
		fields={{ pid: String(p.row.pid), signal: p.signal }}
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
		onresult={killed}
	/>
{/if}

<Dialog.Root open={shown !== null} onOpenChange={(v) => (v ? null : (shown = null))}>
	<Dialog.Content class="sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>{m.processes_command_title({ pid: shown?.pid ?? 0 })}</Dialog.Title>
			<Dialog.Description>{m.processes_command_dialog_desc()}</Dialog.Description>
		</Dialog.Header>
		<pre
			class="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap"
			data-testid="process-command">{shown?.command}{shown?.args ? ` ${shown.args}` : ''}</pre>
	</Dialog.Content>
</Dialog.Root>
