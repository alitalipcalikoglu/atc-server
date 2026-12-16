<script lang="ts">
	// Proof that the daily security patching works: every run with what it installed and what it
	// left out, and the patches that still wait.
	import ListIcon from '@lucide/svelte/icons/list';
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatDateTime } from '#lib/format.js';
	import { nameList, type KeptPackage, type PatchRun } from '#lib/patches.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';

	let {
		runs,
		pending
	}: {
		runs: PatchRun[];
		/** Names of the security patches not installed yet; null when apt could not be asked. */
		pending: string[] | null;
	} = $props();

	const FIRST = 7;
	let all = $state(false);
	let shown = $state<PatchRun | null>(null);
	const visible = $derived(all ? runs : runs.slice(0, FIRST));

	const tones: Record<PatchRun['result'], Tone> = {
		installed: 'ok',
		nothing: 'muted',
		download: 'muted',
		failed: 'err',
		unknown: 'warn'
	};
	const badge = (r: PatchRun): string =>
		({
			installed: m.patches_result_installed({ count: r.packages.length }),
			nothing: m.patches_result_nothing(),
			download: m.patches_result_download(),
			failed: m.patches_result_failed(),
			unknown: m.patches_result_unknown()
		})[r.result];
	const reasons: Record<KeptPackage['reason'], () => string> = {
		hold: m.patches_kept_hold,
		excluded: m.patches_kept_excluded,
		config: m.patches_kept_config,
		related: m.patches_kept_related,
		failed: m.patches_kept_failed,
		other: m.patches_kept_other
	};
	const hasDetail = (r: PatchRun): boolean =>
		r.packages.length > 0 || r.kept.length > 0 || r.error !== null;
	type Package = PatchRun['packages'][number];
</script>

{#snippet runCell(r: PatchRun)}
	<RowTitle name={formatDateTime(r.startedAt)}>
		<StatusBadge tone={tones[r.result]} text={badge(r)} />
		{#if r.kept.length > 0}
			<StatusBadge tone="warn" text={m.patches_kept_count({ count: r.kept.length })} />
		{/if}
	</RowTitle>
	{#if r.packages.length > 0}
		<span class="text-sm break-words text-muted-foreground">
			{nameList(r.packages.map((p) => p.name))}
		</span>
	{/if}
{/snippet}

{#snippet keptCell(k: KeptPackage)}
	<span class="font-mono break-all">{k.name}</span>
	<span class="text-sm break-words text-muted-foreground">{reasons[k.reason]()}</span>
{/snippet}

{#snippet packageCell(p: Package)}
	<span class="font-mono break-all">{p.name}</span>
	{#if p.from && p.to}
		<span class="font-mono text-xs break-all text-muted-foreground">{p.from} → {p.to}</span>
	{/if}
{/snippet}

<Card.Root data-testid="patch-runs">
	<ListHeader title={m.patches_title()} description={m.patches_desc()}>
		{#snippet badges()}
			{#if pending}
				<StatusBadge
					tone={pending.length > 0 ? 'warn' : 'ok'}
					text={pending.length > 0
						? m.patches_pending({ count: pending.length })
						: m.patches_pending_none()}
				/>
			{/if}
		{/snippet}
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		{#if pending && pending.length > 0}
			<div class="flex flex-wrap items-center justify-between gap-3">
				<p class="min-w-0 flex-1 basis-56 text-sm" data-testid="patches-pending">
					{m.patches_pending_names({ names: nameList(pending, 8) })}
				</p>
				<Button
					variant="secondary"
					class="tap"
					href={resolve(localizeHref('/services?tab=updates') as ResolvablePath)}
				>
					{m.patches_open_updates()}
				</Button>
			</div>
		{/if}
		{#if runs.length === 0}
			<EmptyState title={m.patches_empty_title()} description={m.patches_empty_desc()} />
		{:else}
			<RecordTable
				label={m.patches_title()}
				items={visible}
				rowKey={(r: PatchRun) => r.startedAt}
				row={(r: PatchRun) => ({ 'data-testid': 'patch-run', 'data-result': r.result })}
				columns={[{ label: m.patches_col_run(), main: true, wrap: true, cell: runCell }]}
			>
				{#snippet actions(r: PatchRun)}
					{#if hasDetail(r)}
						<Button
							variant="ghost"
							size="icon"
							class="tap"
							aria-label={m.patches_details({ time: formatDateTime(r.startedAt) })}
							onclick={() => (shown = r)}
						>
							<ListIcon />
						</Button>
					{/if}
				{/snippet}
			</RecordTable>
			{#if runs.length > FIRST}
				<div>
					<Button variant="secondary" class="tap" onclick={() => (all = !all)}>
						{all ? m.patches_show_less() : m.patches_show_all({ count: runs.length })}
					</Button>
				</div>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>

<Dialog.Root open={shown !== null} onOpenChange={(v) => (v ? null : (shown = null))}>
	<Dialog.Content class="sm:max-w-2xl">
		{#if shown}
			<Dialog.Header>
				<Dialog.Title>{m.patches_dialog_title()}</Dialog.Title>
				<Dialog.Description>{formatDateTime(shown.startedAt)}</Dialog.Description>
			</Dialog.Header>
			{#if shown.error}
				<div class="text-sm">
					<p class="font-medium text-destructive">{m.patches_result_failed()}</p>
					<code class="text-xs break-all">{shown.error}</code>
				</div>
			{/if}
			{#if shown.kept.length > 0}
				<section class="flex flex-col gap-2">
					<h3 class="text-sm font-medium">{m.patches_kept_title()}</h3>
					<RecordTable
						label={m.patches_kept_title()}
						testid="patch-kept"
						items={shown.kept}
						rowKey={(k: KeptPackage) => k.name}
						columns={[{ label: m.patches_col_package(), main: true, wrap: true, cell: keptCell }]}
					/>
				</section>
			{/if}
			{#if shown.packages.length > 0}
				<section class="flex flex-col gap-2">
					<h3 class="text-sm font-medium">{m.patches_installed_title()}</h3>
					<RecordTable
						label={m.patches_installed_title()}
						testid="patch-packages"
						items={shown.packages}
						rowKey={(p: Package) => `${p.name} ${p.to}`}
						columns={[
							{ label: m.patches_col_package(), main: true, wrap: true, cell: packageCell }
						]}
					/>
				</section>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
