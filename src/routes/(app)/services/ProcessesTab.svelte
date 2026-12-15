<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SortHead from '#lib/components/app/SortHead.svelte';
	import { formatBytes, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { defaultOrder, shortCommand, type ProcessSort, type SortOrder } from '#lib/processes.js';
	import type { ProcessRow } from '#lib/server/system.js';
	import type { ActionOutcome } from '#lib/services.js';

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
	const visible = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return processes.filter(
			(p) =>
				q === '' ||
				String(p.pid) === q ||
				p.user.toLowerCase().includes(q) ||
				p.command.toLowerCase().includes(q)
		);
	});

	let refreshing = $state(false);
	let error = $state<string | null>(null);
	/** The row whose full command line is open in the dialog. */
	let shown = $state<ProcessRow | null>(null);
	/** The kill picked from a row menu, waiting for its confirm. */
	let pending = $state<{ row: ProcessRow; signal: 'TERM' | 'KILL' } | null>(null);
	let confirmOpen = $state(false);

	const columns: { key: ProcessSort; label: () => string; class: string }[] = [
		{ key: 'pid', label: m.processes_col_pid, class: '' },
		{ key: 'user', label: m.processes_col_user, class: 'hidden md:table-cell' },
		{ key: 'cpu', label: m.processes_col_cpu, class: 'text-right' },
		{ key: 'mem', label: m.processes_col_mem, class: 'hidden text-right sm:table-cell' },
		{ key: 'rss', label: m.processes_col_rss, class: 'hidden text-right md:table-cell' },
		{ key: 'elapsed', label: m.processes_col_elapsed, class: 'hidden lg:table-cell' },
		{ key: 'command', label: m.processes_col_command, class: '' }
	];
	// Clicking the active column flips the order; another column starts with its natural order.
	const sortHref = (key: ProcessSort): string =>
		`?tab=processes&sort=${key}&order=${
			key === sort ? (order === 'asc' ? 'desc' : 'asc') : defaultOrder(key)
		}`;
	const actionUrl = (verb: string): string => `?tab=processes&sort=${sort}&order=${order}&/${verb}`;

	async function refresh(): Promise<void> {
		refreshing = true;
		try {
			await invalidateAll();
		} finally {
			refreshing = false;
		}
	}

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

<FormError message={error ?? undefined} />

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.processes_title()}</h2></Card.Title>
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
			{m.processes_description({ count: limit })}
		</Card.Description>
		<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-stretch">
			<SearchField id="process-filter" label={m.processes_filter_label()} bind:value={query} />
			<LoadingButton variant="secondary" class="tap" loading={refreshing} onclick={refresh}>
				{#if !refreshing}<RefreshCwIcon />{/if}
				{refreshing ? m.action_refreshing() : m.action_refresh()}
			</LoadingButton>
		</Card.Action>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		{#if processes.length === 0}
			<EmptyState title={m.processes_empty_title()} description={m.processes_empty_description()} />
		{:else if visible.length === 0}
			<EmptyState
				title={m.processes_filter_empty_title()}
				description={m.processes_filter_empty_desc()}
			/>
		{:else}
			<Table.Root aria-label={m.processes_title()}>
				<Table.Header>
					<Table.Row>
						{#each columns as col (col.key)}
							<SortHead
								label={col.label()}
								active={sort === col.key}
								{order}
								href={sortHref(col.key)}
								class={col.class}
							/>
						{/each}
						<Table.Head class="text-right">
							<span class="sr-only">{m.processes_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as p (p.pid)}
						<Table.Row data-testid="process-row" data-command={p.command}>
							<Table.Cell class="tabular-nums">{p.pid}</Table.Cell>
							<Table.Cell class="hidden md:table-cell">{p.user}</Table.Cell>
							<Table.Cell class="text-right tabular-nums">{formatPercent(p.cpuPct)}</Table.Cell>
							<Table.Cell class="hidden text-right tabular-nums sm:table-cell">
								{formatPercent(p.memPct)}
							</Table.Cell>
							<Table.Cell class="hidden text-right tabular-nums md:table-cell">
								{formatBytes(p.rssBytes)}
							</Table.Cell>
							<Table.Cell class="hidden tabular-nums lg:table-cell">{p.elapsed}</Table.Cell>
							<Table.Cell>
								<button
									type="button"
									class="tap font-mono whitespace-nowrap hover:underline"
									title={m.processes_command_open()}
									data-testid="process-command-cell"
									onclick={() => (shown = p)}
								>
									{shortCommand(p.command)}
								</button>
							</Table.Cell>
							<Table.Cell class="text-right">
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="outline"
												size="icon"
												class="tap"
												aria-label={m.processes_row_menu({ pid: p.pid })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										<DropdownMenu.Item class="tap" onSelect={() => ask(p, 'TERM')}>
											{m.processes_kill()}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											class="tap"
											variant="destructive"
											onSelect={() => ask(p, 'KILL')}
										>
											{m.processes_kill_force()}
										</DropdownMenu.Item>
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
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
