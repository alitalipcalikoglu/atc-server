<script lang="ts">
	// The end of a list that loads in pages: the next page comes when this comes into view (a scroll),
	// or with the button (keyboard, or a browser without the observer). One page at a time. A page
	// that did not come is said here, once, and asked for again only with the button.
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import { asksByItself, pageCame, type PageLoad } from '#lib/load-more.js';
	import * as m from '#lib/paraglide/messages.js';

	let { more, load }: { more: boolean; load: PageLoad } = $props();

	let busy = $state(false);
	let failed = $state(false);
	let end = $state<HTMLElement>();
	async function next(): Promise<void> {
		if (busy || !more) return;
		busy = true;
		try {
			failed = !(await pageCame(load));
		} finally {
			busy = false;
		}
	}
	// made again after each page: one still in view loads the next at once
	$effect(() => {
		if (!end || typeof IntersectionObserver === 'undefined') return;
		if (!asksByItself({ more, busy, failed })) return;
		const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void next(), {
			rootMargin: '200px'
		});
		seen.observe(end);
		return () => seen.disconnect();
	});
</script>

{#if more}
	<div bind:this={end} class="flex flex-col items-center gap-2 pt-3" data-testid="load-more">
		{#if failed && !busy}
			<p class="text-sm text-destructive" role="alert" data-testid="load-more-failed">
				{m.list_load_more_failed()}
			</p>
		{/if}
		<LoadingButton
			type="button"
			variant="secondary"
			class="tap"
			loading={busy}
			onclick={() => void next()}
		>
			{busy ? m.list_loading_more() : failed ? m.list_load_more_retry() : m.list_load_more()}
		</LoadingButton>
	</div>
{/if}
