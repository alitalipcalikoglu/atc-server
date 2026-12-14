<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import Hint from '#lib/components/app/Hint.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import ServiceActionMenu from '#lib/components/app/ServiceActionMenu.svelte';
	import ServiceActionRunner from '#lib/components/app/ServiceActionRunner.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { activeTone, isProtectedUnit } from '#lib/services.js';
	import { enabledLabel, stateLabel } from '#lib/service-labels.js';
	import type { ServiceRow } from '#lib/server/system.js';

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

	const visible = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return services.filter(
			(s) =>
				inScope(s) &&
				(q === '' || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
		);
	});
</script>

<ServiceActionRunner>
	{#snippet children(run, busy)}
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.services_title()}</h2></Card.Title>
				<Card.Description>{m.services_description()}</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-4">
				<div class="flex min-w-0 flex-wrap items-end justify-between gap-3">
					<div class="min-w-48 flex-1 sm:max-w-sm">
						<TextField
							id="service-filter"
							name="q"
							label={m.services_filter_label()}
							bind:value={query}
						/>
					</div>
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
					<Table.Root aria-label={m.services_title()}>
						<Table.Header>
							<Table.Row>
								<Table.Head>{m.services_col_name()}</Table.Head>
								<Table.Head class="hidden lg:table-cell">{m.services_col_description()}</Table.Head>
								<Table.Head>{m.services_col_status()}</Table.Head>
								<Table.Head class="hidden sm:table-cell">{m.services_col_enabled()}</Table.Head>
								<Table.Head class="text-right">{m.services_col_actions()}</Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each visible as svc (svc.name)}
								<Table.Row data-testid="service-row" data-unit={svc.name}>
									<Table.Cell class="align-middle">
										<a
											href={resolve(
												localizeHref(`/services/${encodeURIComponent(svc.name)}`) as ResolvablePath
											)}
											class="font-mono break-all underline-offset-4 hover:underline"
										>
											{svc.name}
										</a>
									</Table.Cell>
									<Table.Cell class="hidden align-middle text-muted-foreground lg:table-cell">
										{svc.description}
									</Table.Cell>
									<Table.Cell class="align-middle">
										<StatusBadge tone={activeTone(svc.active)} text={stateLabel(svc.active)} />
									</Table.Cell>
									<Table.Cell class="hidden align-middle sm:table-cell">
										{enabledLabel(svc.enabled)}
									</Table.Cell>
									<Table.Cell class="align-middle">
										<div class="flex items-center justify-end gap-1">
											{#if isProtectedUnit(svc.name)}
												<Hint text={m.services_protected_hint()} />
											{/if}
											<ServiceActionMenu
												name={svc.name}
												active={svc.active}
												enabled={svc.enabled}
												{busy}
												{run}
											/>
										</div>
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				{/if}
			</Card.Content>
		</Card.Root>
	{/snippet}
</ServiceActionRunner>
