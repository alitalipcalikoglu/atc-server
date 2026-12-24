<script lang="ts">
	import Muted from '#lib/components/app/Muted.svelte';
	// Pages of a long list: previous, where we are, next. With `href` the page lives in the URL
	// (`?page=`); with `onpage` in the table that shows it (`RecordTable`).
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		page,
		pages,
		total,
		href,
		onpage
	}: {
		page: number;
		pages: number;
		/** Records over all pages. */
		total: number;
		href?: (page: number) => string;
		onpage?: (page: number) => void;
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
			href={href && page > 1 ? href(page - 1) : undefined}
			onclick={onpage && (() => onpage(page - 1))}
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
			href={href && page < pages ? href(page + 1) : undefined}
			onclick={onpage && (() => onpage(page + 1))}
			disabled={page >= pages}
			data-sveltekit-noscroll
		>
			{m.pagination_next()}<ChevronRightIcon />
		</Button>
	</nav>
{/if}
