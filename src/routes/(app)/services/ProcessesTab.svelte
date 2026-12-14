<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import { formatBytes, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ProcessRow } from '#lib/server/system.js';
	import type { ActionOutcome } from '#lib/services.js';

	type Sort = 'cpu' | 'mem';
	let {
		processes,
		sort,
		limit,
		onsort
	}: {
		processes: readonly ProcessRow[];
		sort: Sort;
		limit: number;
		onsort: (sort: Sort) => void;
	} = $props();

	let refreshing = $state(false);
	let error = $state<string | null>(null);

	const sortOptions = [
		{ value: 'cpu' as Sort, label: m.processes_sort_cpu() },
		{ value: 'mem' as Sort, label: m.processes_sort_mem() }
	];
	const actionUrl = (verb: string): string => `?tab=processes&sort=${sort}&/${verb}`;

	async function refresh(): Promise<void> {
		refreshing = true;
		try {
			await invalidateAll();
		} finally {
			refreshing = false;
		}
	}

	function killed(p: ProcessRow, signal: 'TERM' | 'KILL', result: ActionOutcome): void {
		const data =
			result.type === 'success' ? (result.data as { ok?: boolean; error?: string }) : null;
		if (data?.ok) {
			error = null;
			toast.success(m.processes_kill_done({ command: p.command, pid: p.pid, signal }));
		} else if (result.type !== 'redirect') {
			error = data?.error ?? m.services_error_invalid();
		}
	}
</script>

{#snippet killButtons(p: ProcessRow)}
	<div class="flex flex-wrap gap-2">
		<ConfirmForm
			action={actionUrl('kill')}
			fields={{ pid: String(p.pid), signal: 'TERM' }}
			label={m.processes_kill()}
			title={m.processes_kill_title({ command: p.command, pid: p.pid })}
			description={m.processes_kill_description()}
			confirmLabel={m.processes_kill_confirm()}
			onresult={(r: ActionOutcome) => killed(p, 'TERM', r)}
		/>
		<ConfirmForm
			action={actionUrl('kill')}
			fields={{ pid: String(p.pid), signal: 'KILL' }}
			label={m.processes_kill_force()}
			title={m.processes_kill_force_title({ command: p.command, pid: p.pid })}
			description={m.processes_kill_force_description()}
			confirmLabel={m.processes_kill_force_confirm()}
			onresult={(r: ActionOutcome) => killed(p, 'KILL', r)}
		/>
	</div>
{/snippet}

<FormError message={error ?? undefined} />

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.processes_title()}</h2></Card.Title>
		<Card.Description>{m.processes_description({ count: limit })}</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
			<SegmentedControl
				value={sort}
				options={sortOptions}
				label={m.processes_sort_label()}
				onchange={onsort}
			/>
			<LoadingButton variant="secondary" class="tap" loading={refreshing} onclick={refresh}>
				{#if !refreshing}<RefreshCwIcon />{/if}
				{refreshing ? m.action_refreshing() : m.action_refresh()}
			</LoadingButton>
		</div>
		{#if processes.length === 0}
			<EmptyState title={m.processes_empty_title()} description={m.processes_empty_description()} />
		{:else}
			<Table.Root aria-label={m.processes_title()}>
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.processes_col_pid()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.processes_col_user()}</Table.Head>
						<Table.Head class="text-right">{m.processes_col_cpu()}</Table.Head>
						<Table.Head class="hidden text-right sm:table-cell">{m.processes_col_mem()}</Table.Head>
						<Table.Head class="hidden text-right md:table-cell">{m.processes_col_rss()}</Table.Head>
						<Table.Head class="hidden lg:table-cell">{m.processes_col_elapsed()}</Table.Head>
						<Table.Head>{m.processes_col_command()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.processes_col_actions()}</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each processes as p (p.pid)}
						<Table.Row data-testid="process-row">
							<Table.Cell class="align-top tabular-nums">{p.pid}</Table.Cell>
							<Table.Cell class="hidden align-top md:table-cell">{p.user}</Table.Cell>
							<Table.Cell class="text-right align-top tabular-nums">
								{formatPercent(p.cpuPct)}
							</Table.Cell>
							<Table.Cell class="hidden text-right align-top tabular-nums sm:table-cell">
								{formatPercent(p.memPct)}
							</Table.Cell>
							<Table.Cell class="hidden text-right align-top tabular-nums md:table-cell">
								{formatBytes(p.rssBytes)}
							</Table.Cell>
							<Table.Cell class="hidden align-top tabular-nums lg:table-cell">
								{p.elapsed}
							</Table.Cell>
							<Table.Cell class="min-w-40 align-top">
								<div class="font-mono break-all">{p.command}</div>
								<div class="text-xs break-all text-muted-foreground">{p.args}</div>
								<div class="mt-2 sm:hidden">{@render killButtons(p)}</div>
							</Table.Cell>
							<Table.Cell class="hidden align-top sm:table-cell">
								{@render killButtons(p)}
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
