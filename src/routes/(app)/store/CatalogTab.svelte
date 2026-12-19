<script lang="ts">
	// Store › Apps: every template of every source as a tile; "Install…" asks its questions.
	import PackageIcon from '@lucide/svelte/icons/package';
	import { page } from '$app/state';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FilterTabs from '#lib/components/app/FilterTabs.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import StoreTile from '#lib/components/store/StoreTile.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { STORE_CATEGORIES, type StoreCategory, type StoreItem } from '#lib/store.js';
	import { categoryLabels, sourceLabel } from '#lib/components/store/labels.js';
	import InstallDialog from './InstallDialog.svelte';

	let { items, stacks }: { items: StoreItem[]; stacks: string[] } = $props();

	type Filter = 'all' | StoreCategory;
	const filter = $derived.by((): Filter => {
		const c = page.url.searchParams.get('category');
		return STORE_CATEGORIES.find((x) => x === c) ?? 'all';
	});
	const used = $derived(STORE_CATEGORIES.filter((c) => items.some((i) => i.category === c)));
	let query = $state('');
	const shown = $derived(
		items.filter(
			(i) =>
				(filter === 'all' || i.category === filter) &&
				(query.trim() === '' ||
					`${i.name} ${i.description}`.toLowerCase().includes(query.trim().toLowerCase()))
		)
	);
	const href = (c: Filter): string => (c === 'all' ? '?tab=catalog' : `?tab=catalog&category=${c}`);

	let installing = $state<StoreItem | null>(null);
</script>

<SectionCard title={m.store_catalog_title()} description={m.store_catalog_desc()} layout="stack">
	{#snippet tools()}
		<SearchField
			id="store-search"
			label={m.store_search_label()}
			count={items.length}
			bind:value={query}
		/>
	{/snippet}
	{#if used.length > 1}
		<FilterTabs
			value={filter}
			options={[
				{ value: 'all' as Filter, label: m.store_category_all() },
				...used.map((c) => ({ value: c, label: categoryLabels[c]() }))
			]}
			label={m.store_category_label()}
			{href}
		/>
	{/if}
	{#if shown.length === 0}
		<EmptyState
			icon={PackageIcon}
			title={m.store_catalog_empty_title()}
			description={m.store_catalog_empty_desc()}
		/>
	{:else}
		<ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="store-items">
			{#each shown as item (item.ref)}
				<li
					class="flex min-w-0 flex-col gap-3 rounded-lg border p-4"
					data-testid="store-item"
					data-ref={item.ref}
				>
					<div class="flex min-w-0 items-start gap-3">
						<StoreTile name={item.name} color={item.color} />
						<div class="flex min-w-0 flex-col gap-1">
							<h3 class="font-medium break-words">{item.name}</h3>
							<div class="flex flex-wrap gap-1">
								<StatusBadge tone="muted" icon={false} text={categoryLabels[item.category]()} />
								{#if item.source !== 'builtin'}
									<StatusBadge tone="info" icon={false} text={sourceLabel(item)} />
								{/if}
								{#if item.installed > 0}
									<StatusBadge
										tone="ok"
										text={m.store_installed_count({ count: item.installed })}
									/>
								{/if}
							</div>
						</div>
					</div>
					<Muted>{item.description}</Muted>
					<div class="mt-auto flex flex-wrap items-center justify-between gap-2">
						<Muted as="span">{m.store_version({ version: item.version })}</Muted>
						<Button
							variant="secondary"
							class="tap"
							data-testid="store-install"
							onclick={() => (installing = item)}
						>
							{m.store_install()}
						</Button>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</SectionCard>

<InstallDialog bind:item={installing} {stacks} />
