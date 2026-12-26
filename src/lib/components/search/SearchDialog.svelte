<script lang="ts">
	// Search over the whole panel (Ctrl+K): pages and tabs at once, then the sites, apps, containers
	// and databases the server finds for the text (a few of each, however many there are). No cmdk:
	// it writes inline styles the CSP forbids.
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import { href } from '#lib/href.js';
	import { track } from '#lib/loading.svelte.js';
	import { pageItems, searchItems, type SearchItem, type SearchKind } from '#lib/search-pages.js';
	import { toolWindows } from '#lib/tool-windows.svelte.js';
	import { toast } from '#lib/toast.js';
	import { cn } from '#lib/utils.js';
	import * as m from '#lib/paraglide/messages.js';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	const kinds: Record<SearchKind, () => string> = {
		page: m.search_kind_page,
		site: m.search_kind_site,
		app: m.search_kind_app,
		container: m.search_kind_container,
		stack: m.search_kind_stack,
		database: m.search_kind_database
	};
	const pages = pageItems();

	let found = $state.raw<readonly SearchItem[]>([]);
	let failed = $state(false);
	let query = $state('');
	let picked = $state(0);
	let list = $state<HTMLElement | null>(null);
	const shown = $derived(searchItems([...pages, ...found], query));
	const active = $derived(Math.min(picked, shown.length - 1));

	/** Waits this long after a key before asking: typing a word is one request, not one per letter. */
	const TYPING_MS = 200;
	let asked = false;
	// what was found stays until the answer for the new text is there: the list does not jump
	$effect(() => {
		const text = query.trim();
		const stop = new AbortController();
		const ask = () =>
			getJson<Replies['search']>(`/api/search?q=${encodeURIComponent(text)}`, {
				signal: stop.signal,
				quiet: true
			})
				.then(({ items }) => {
					found = items;
					failed = false;
				})
				.catch(() => {
					if (!stop.signal.aborted) failed = true;
				});
		// the first look is a page load like any other; the ones while typing run quietly
		const first = untrack(() => !asked);
		asked = true;
		const timer = first ? null : setTimeout(() => void ask(), TYPING_MS);
		if (first) untrack(() => void track(ask()));
		return () => {
			if (timer) clearTimeout(timer);
			stop.abort();
		};
	});

	/** The terminal and the files open over the current page; everything else is a page to go to. */
	function windowFor(path: string): (() => Promise<void>) | null {
		if (path === '/terminal') return () => toolWindows.openTerminal();
		if (path === '/files') return () => toolWindows.openFiles();
		return null;
	}
	function choose(item: SearchItem): void {
		open = false;
		const start = windowFor(item.path);
		if (start) start().catch(() => toast.error(m.tool_window_failed()));
		else void goto(href(item.path));
	}
	function onclick(e: MouseEvent, item: SearchItem): void {
		// a new tab or window, as with any link
		if (e.ctrlKey || e.metaKey || e.shiftKey) return;
		e.preventDefault();
		choose(item);
	}
	function onkeydown(e: KeyboardEvent): void {
		if (e.isComposing || shown.length === 0) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			choose(shown[active]);
		} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const step = e.key === 'ArrowDown' ? 1 : -1;
			picked = (active + step + shown.length) % shown.length;
			list?.children[picked]?.scrollIntoView({ block: 'nearest' });
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content resizable={false} interactOutsideBehavior="close" data-testid="search-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.search_title()}</Dialog.Title>
			<Dialog.Description>{m.search_desc()}</Dialog.Description>
		</Dialog.Header>
		<!-- dup-check: allow unnamed-field (the window's one field, named by its title) -->
		<Input
			type="text"
			role="combobox"
			aria-expanded="true"
			aria-controls="search-results"
			aria-activedescendant={shown.length ? `search-result-${active}` : undefined}
			aria-label={m.search_field()}
			placeholder={m.search_field()}
			autocomplete="off"
			spellcheck="false"
			bind:value={query}
			oninput={() => {
				picked = 0;
				list?.scrollTo({ top: 0 });
			}}
			{onkeydown}
			autofocus
		/>
		<!-- one height for every answer, so the window never jumps while typing -->
		<div class="relative h-[50vh] min-h-64">
			<div
				bind:this={list}
				id="search-results"
				role="listbox"
				aria-label={m.search_title()}
				class="h-full overflow-y-auto"
			>
				{#each shown as item, i (`${item.kind}:${item.path}:${item.name}`)}
					<a
						id="search-result-{i}"
						role="option"
						aria-selected={i === active}
						tabindex="-1"
						href={href(item.path)}
						onclick={(e) => onclick(e, item)}
						class={cn(
							'tap flex min-h-9 min-w-0 items-center gap-3 rounded-sm px-2 py-1.5 text-sm hover:bg-muted',
							i === active && 'bg-muted'
						)}
					>
						<span class="min-w-0 shrink truncate font-medium">{item.name}</span>
						{#if item.detail}
							<span class="min-w-0 flex-1 truncate text-muted-foreground">{item.detail}</span>
						{/if}
						<span class="ml-auto shrink-0 text-xs text-muted-foreground">{kinds[item.kind]()}</span>
					</a>
				{/each}
			</div>
			{#if shown.length === 0}
				<div class="absolute inset-x-0 top-6 text-center" role="status">
					<Muted>{m.search_empty()}</Muted>
				</div>
			{/if}
		</div>
		<!-- its line is always there, so the window keeps its height -->
		<div class="min-h-5" aria-live="polite">
			{#if failed}<Muted>{m.search_partial()}</Muted>{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
