<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import ServiceActionMenu from '#lib/components/app/ServiceActionMenu.svelte';
	import ServiceActionRunner from '#lib/components/app/ServiceActionRunner.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { activeTone } from '#lib/services.js';
	import { enabledLabel, stateLabel } from '#lib/service-labels.js';
	import type { ServiceRow } from '#lib/server/system.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let { services }: { services: readonly ServiceRow[] } = $props();

	type Scope = 'all' | 'active' | 'inactive';
	let query = $state('');
	let scope = $state<Scope>('all');

	const scopeOptions = [
		{ value: 'all' as Scope, label: m.services_scope_all() },
		{ value: 'active' as Scope, label: m.services_scope_active() },
		{ value: 'inactive' as Scope, label: m.services_scope_inactive() }
	];
	const inScope = (s: ServiceRow) =>
		scope === 'all' || (scope === 'active') === (s.active === 'active');

	const visible = $derived(
		services.filter((s) => inScope(s) && matchesQuery(query, s.name, s.description))
	);
</script>

{#snippet nameCell(svc: ServiceRow)}
	<a
		href={resolve(localizeHref(`/services/${encodeURIComponent(svc.name)}`) as ResolvablePath)}
		class="font-mono break-all underline-offset-4 hover:underline"
	>
		{svc.name}
	</a>
{/snippet}

{#snippet statusCell(svc: ServiceRow)}
	<StatusBadge tone={activeTone(svc.active)} text={stateLabel(svc.active)} />
{/snippet}

<ServiceActionRunner>
	{#snippet children(run, busy)}
		<Card.Root>
			<ListHeader title={m.services_title()} description={m.services_description()}>
				<SearchField id="service-filter" label={m.services_filter_label()} bind:value={query} />
				<RefreshButton scope="services" />
			</ListHeader>
			<Card.Content class="flex flex-col gap-4">
				<div class="flex min-w-0 flex-wrap items-center justify-end gap-3">
					<SegmentedControl
						value={scope}
						options={scopeOptions}
						label={m.services_scope_label()}
						onchange={(v: Scope) => (scope = v)}
					/>
				</div>
				{#if visible.length === 0}
					<EmptyState
						title={m.services_empty_title()}
						description={m.services_empty_description()}
					/>
				{:else}
					<RecordTable
						label={m.services_title()}
						items={visible}
						rowKey={(svc: ServiceRow) => svc.name}
						row={(svc: ServiceRow) => ({ 'data-testid': 'service-row', 'data-unit': svc.name })}
						columns={[
							{ label: m.services_col_name(), main: true, cell: nameCell },
							{
								label: m.services_col_description(),
								hideBelow: 'lg',
								muted: true,
								text: (svc: ServiceRow) => svc.description
							},
							{ label: m.services_col_status(), cell: statusCell },
							{
								label: m.services_col_enabled(),
								hideBelow: 'sm',
								text: (svc: ServiceRow) => enabledLabel(svc.enabled)
							}
						]}
					>
						{#snippet actions(svc: ServiceRow)}
							<ServiceActionMenu
								name={svc.name}
								active={svc.active}
								enabled={svc.enabled}
								{busy}
								{run}
							/>
						{/snippet}
					</RecordTable>
				{/if}
			</Card.Content>
		</Card.Root>
	{/snippet}
</ServiceActionRunner>
