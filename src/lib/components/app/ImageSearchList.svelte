<script lang="ts">
	import { Latest } from '#lib/latest.js';
	import { track } from '#lib/loading.svelte.js';
	// Docker Hub hits for a search an ImageSearchField asks for (Enter in the field or "İmaj bul"):
	// the repository part only, a tag stays local; a hit fills the field.
	import StarIcon from '@lucide/svelte/icons/star';
	import { Button } from '#lib/components/ui/button/index.js';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ImageHit } from '#lib/server/docker/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		term,
		selected,
		onpick
	}: {
		/** What to search; a change runs the search, '' clears the list. */
		term: string;
		/** The image field's current value, to mark the picked hit. */
		selected: string;
		onpick: (name: string) => void;
	} = $props();

	let hits = $state<ImageHit[]>([]);
	let searching = $state(false);
	let failed = $state(false);
	let lastTerm = $state('');

	// "nginx:1.27" searches "nginx"; "ghcr.io/x/y" is a registry path, not a Hub search
	const query = $derived.by(() => {
		const repo = term.trim().split(':')[0] ?? '';
		return repo.length >= 2 && !repo.includes('.') ? repo : '';
	});

	$effect(() => {
		const q = query;
		if (!q) {
			hits = [];
			lastTerm = '';
			return;
		}
		if (q !== lastTerm) void search(q);
	});

	const asked = new Latest();
	async function search(q: string): Promise<void> {
		searching = true;
		failed = false;
		try {
			const got = await asked.run(async (signal) => {
				const res = await track(fetch(`/api/docker/search?q=${encodeURIComponent(q)}`, { signal }));
				if (!res.ok) throw new Error(String(res.status));
				return (await res.json()) as { images: ImageHit[] };
			});
			if (!got || q !== query) return;
			hits = got.value.images;
			lastTerm = q;
		} catch {
			// the newest search failed: an earlier one's error never empties newer hits
			failed = true;
			hits = [];
		} finally {
			if (!asked.busy) searching = false;
		}
	}
	const stars = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
</script>

{#if query}
	<div class="flex min-w-0 flex-col gap-1.5" data-testid="image-search">
		<Muted as="div" aria-live="polite">
			{#if searching}
				{m.docker_image_search_loading()}
			{:else if failed}
				{m.docker_image_search_failed()}
			{:else if hits.length === 0 && lastTerm}
				{m.docker_image_search_empty()}
			{:else if hits.length > 0}
				{m.docker_image_search_hint({ count: hits.length })}
			{/if}
		</Muted>
		<!-- at its full height from the first search on: the fields below it stay where they are -->
		<ul
			class="h-56 divide-y overflow-y-auto rounded-md border"
			aria-label={m.docker_image_search_list()}
		>
			{#each hits as hit (hit.name)}
				<li>
					<Button
						type="button"
						variant="ghost"
						class="tap h-auto w-full justify-start gap-3 rounded-none px-3 py-2 text-left whitespace-normal"
						data-testid="image-hit"
						data-name={hit.name}
						aria-pressed={selected.split(':')[0] === hit.name}
						onclick={() => onpick(hit.name)}
					>
						<span class="flex min-w-0 flex-1 flex-col gap-0.5">
							<span class="flex min-w-0 flex-wrap items-center gap-2">
								<span class="font-mono break-all">{hit.name}</span>
								{#if hit.official}
									<StatusBadge tone="ok" text={m.docker_image_official()} />
								{/if}
							</span>
							{#if hit.description}
								<span class="line-clamp-2 text-xs text-muted-foreground">{hit.description}</span>
							{/if}
						</span>
						<span class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
							<StarIcon class="size-3.5" aria-hidden="true" />{stars(hit.stars)}
						</span>
					</Button>
				</li>
			{/each}
		</ul>
	</div>
{/if}
