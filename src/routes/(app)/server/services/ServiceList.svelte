<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import ServiceActionMenu from '#lib/components/app/ServiceActionMenu.svelte';
	import ServiceActionRunner from '#lib/components/app/ServiceActionRunner.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { activeTone } from '#lib/services.js';
	import { live } from '#lib/live.svelte.js';
	import { enabledLabel, stateLabel } from '#lib/service-labels.js';
	import type { ServiceRow } from '#lib/server/host/system.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

	let { services: listed }: { services: readonly ServiceRow[] } = $props();
	// a unit that changes while the page is open shows its new state at once
	const services = $derived(listed.map((s) => live.unit(s.name, s)));

	type Scope = 'all' | 'active' | 'inactive';
	let query = $state(addressQuery());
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
		href={href(`/server/services/${encodeURIComponent(svc.name)}`)}
		class="font-mono wrap-anywhere underline-offset-4 hover:underline"
	>
		{svc.name}
	</a>
{/snippet}

{#snippet statusCell(svc: ServiceRow)}
	<StatusBadge tone={activeTone(svc.active)} text={stateLabel(svc.active)} />
{/snippet}

<ServiceActionRunner>
	{#snippet children(run, busy)}
		<SectionCard title={m.services_title()} description={m.services_description()} layout="stack">
			{#snippet tools()}
				<SearchField id="service-filter" label={m.services_filter_label()} bind:value={query} />
				<RefreshButton scope="services" />
			{/snippet}

			<div class="flex min-w-0 flex-wrap items-center justify-end gap-3">
				<SegmentedControl
					value={scope}
					options={scopeOptions}
					label={m.services_scope_label()}
					onchange={(v: Scope) => (scope = v)}
				/>
			</div>
			<RecordTable
				label={m.services_title()}
				items={visible}
				empty={{ title: m.services_empty_title(), description: m.services_empty_description() }}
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
		</SectionCard>
	{/snippet}
</ServiceActionRunner>
