<script lang="ts">
	// The end of a list that loads in pages: the next page comes when this comes into view (a scroll),
	// or with the button (keyboard, or a browser without the observer). One page at a time.
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { more, load }: { more: boolean; load: () => Promise<void> } = $props();

	let busy = $state(false);
	let end = $state<HTMLElement>();
	async function next(): Promise<void> {
		if (busy || !more) return;
		busy = true;
		try {
			await load();
		} finally {
			busy = false;
		}
	}
	// made again after each page: one still in view loads the next at once
	$effect(() => {
		if (!end || !more || busy || typeof IntersectionObserver === 'undefined') return;
		const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void next(), {
			rootMargin: '200px'
		});
		seen.observe(end);
		return () => seen.disconnect();
	});
</script>

{#if more}
	<div bind:this={end} class="flex justify-center pt-3" data-testid="load-more">
		<LoadingButton
			type="button"
			variant="secondary"
			class="tap"
			loading={busy}
			onclick={() => void next()}
		>
			{busy ? m.list_loading_more() : m.list_load_more()}
		</LoadingButton>
	</div>
{/if}
