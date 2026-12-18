<script lang="ts">
	import Muted from '#lib/components/app/Muted.svelte';
	// Page links of a long list whose page lives in the URL (`?page=`): previous, where we are, next.
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		page,
		pages,
		total,
		href
	}: {
		page: number;
		pages: number;
		/** Records over all pages. */
		total: number;
		href: (page: number) => string;
	} = $props();
</script>

{#if pages > 1}
	<nav
		class="flex flex-wrap items-center justify-between gap-2"
		aria-label={m.pagination_label()}
		data-testid="pagination"
	>
		<Button
			variant="secondary"
			class="tap"
			href={page > 1 ? href(page - 1) : undefined}
			disabled={page <= 1}
			data-sveltekit-noscroll
		>
			<ChevronLeftIcon />{m.pagination_previous()}
		</Button>
		<Muted as="span" aria-current="page">
			{m.pagination_where({ page, pages, total })}
		</Muted>
		<Button
			variant="secondary"
			class="tap"
			href={page < pages ? href(page + 1) : undefined}
			disabled={page >= pages}
			data-sveltekit-noscroll
		>
			{m.pagination_next()}<ChevronRightIcon />
		</Button>
	</nav>
{/if}
