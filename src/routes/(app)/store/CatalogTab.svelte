<script lang="ts">
	// Store › Apps: every template of every source as a tile; "Install…" asks its questions.
	import PackageIcon from '@lucide/svelte/icons/package';
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import ListPagination from '#lib/components/app/ListPagination.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FilterTabs from '#lib/components/app/FilterTabs.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import StoreTile from '#lib/components/store/StoreTile.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import {
		STORE_CATEGORIES,
		type StoreCategory,
		type StoreItem,
		type StorePage
	} from '#lib/store.js';
	import { categoryLabels, sourceLabel } from '#lib/components/store/labels.js';
	import InstallDialog from './InstallDialog.svelte';

	let {
		catalog,
		stacks,
		dnsReady = false
	}: { catalog: StorePage; stacks: string[]; dnsReady?: boolean } = $props();

	type Filter = 'all' | StoreCategory;
	const filter = $derived.by((): Filter => {
		const c = page.url.searchParams.get('category');
		return STORE_CATEGORIES.find((x) => x === c) ?? 'all';
	});
	// search and filter run on the server: only the page shown travels
	let query = $state(page.url.searchParams.get('q') ?? '');
	const link = (opts: { category?: Filter; q?: string; page?: number }): string => {
		const c = opts.category ?? filter;
		const q = (opts.q ?? page.url.searchParams.get('q') ?? '').trim();
		const n = opts.page ?? 1;
		const pairs: [string, string][] = [
			['tab', 'catalog'],
			...(c !== 'all' ? [['category', c] as [string, string]] : []),
			...(q !== '' ? [['q', q] as [string, string]] : []),
			...(n > 1 ? [['page', String(n)] as [string, string]] : [])
		];
		return `?${new URLSearchParams(pairs).toString()}`;
	};
	const href = (c: Filter): string => link({ category: c });
	// typing searches after a short pause, one request per pause; Enter searches at once
	let timer: ReturnType<typeof setTimeout> | undefined;
	const search = (now = false): void => {
		clearTimeout(timer);
		const q = query.trim();
		if (q === (page.url.searchParams.get('q') ?? '').trim()) return;
		timer = setTimeout(
			() => void goto(link({ q }), { reset: false, replace: true }),
			now ? 0 : 300
		);
	};
	$effect(() => {
		void query;
		untrack(() => search());
	});

	let installing = $state<StoreItem | null>(null);
</script>

<SectionCard title={m.store_catalog_title()} description={m.store_catalog_desc()} layout="stack">
	{#snippet tools()}
		<form
			method="GET"
			class="contents"
			onsubmit={(e) => {
				e.preventDefault();
				search(true);
			}}
		>
			<input type="hidden" name="tab" value="catalog" />
			{#if filter !== 'all'}
				<input type="hidden" name="category" value={filter} />
			{/if}
			<SearchField
				id="store-search"
				label={m.store_search_label()}
				count={catalog.all}
				bind:value={query}
			/>
		</form>
	{/snippet}
	{#if catalog.categories.length > 1}
		<FilterTabs
			value={filter}
			options={[
				{ value: 'all' as Filter, label: m.store_category_all() },
				...catalog.categories.map((c) => ({ value: c, label: categoryLabels[c]() }))
			]}
			label={m.store_category_label()}
			{href}
		/>
	{/if}
	{#if catalog.items.length === 0}
		<EmptyState
			icon={PackageIcon}
			title={m.store_catalog_empty_title()}
			description={m.store_catalog_empty_desc()}
		/>
	{:else}
		<ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="store-items">
			{#each catalog.items as item (item.ref)}
				<li
					class="flex min-w-0 flex-col gap-3 rounded-lg border p-4"
					data-testid="store-item"
					data-ref={item.ref}
				>
					<div class="flex min-w-0 items-start gap-3">
						<StoreTile name={item.name} color={item.color} />
						<div class="flex min-w-0 flex-1 flex-col gap-1">
							<div class="flex min-w-0 items-start justify-between gap-2">
								<h3 class="min-w-0 font-medium break-words">{item.name}</h3>
								<span class="shrink-0">
									<StatusBadge tone="muted" icon={false} text={categoryLabels[item.category]()} />
								</span>
							</div>
							<div class="flex flex-wrap gap-1 empty:hidden">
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
		<ListPagination
			page={catalog.page}
			pages={catalog.pages}
			total={catalog.total}
			href={(p: number) => link({ page: p })}
		/>
	{/if}
</SectionCard>

<InstallDialog bind:item={installing} {stacks} {dnsReady} />
