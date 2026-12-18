<script lang="ts">
	// Pull down at the top of the page to refresh, in the installed app only (a browser tab keeps
	// its own gesture): a short pull reloads the page data, a long one the whole page.
	import { invalidateAll } from '$app/navigation';
	import { pwa } from '#lib/pwa.svelte.js';
	import { PULL_REFRESH, pullAction, pullDistance } from '#lib/pull.js';
	import * as m from '#lib/paraglide/messages.js';

	let distance = $state(0);
	const action = $derived(pullAction(distance));

	$effect(() => {
		if (!pwa.standalone) return;
		let startY: number | null = null;
		const start = (e: TouchEvent) => {
			const target = e.target instanceof Element ? e.target : null;
			// not inside a dialog, a menu or a scrolled pane: those scroll on their own
			if (
				window.scrollY > 0 ||
				e.touches.length !== 1 ||
				target?.closest('[role="dialog"],[role="menu"],[data-no-pull]') ||
				scrolledAncestor(target)
			)
				return;
			startY = e.touches[0].clientY;
		};
		const move = (e: TouchEvent) => {
			if (startY === null) return;
			distance = pullDistance(e.touches[0].clientY - startY);
		};
		const end = () => {
			if (startY === null) return;
			startY = null;
			const a = pullAction(distance);
			distance = 0;
			if (a === 'reload') location.reload();
			else if (a === 'refresh') void invalidateAll();
		};
		window.addEventListener('touchstart', start, { passive: true });
		window.addEventListener('touchmove', move, { passive: true });
		window.addEventListener('touchend', end);
		window.addEventListener('touchcancel', end);
		return () => {
			window.removeEventListener('touchstart', start);
			window.removeEventListener('touchmove', move);
			window.removeEventListener('touchend', end);
			window.removeEventListener('touchcancel', end);
		};
	});

	function scrolledAncestor(el: Element | null): boolean {
		for (let n = el; n && n !== document.body; n = n.parentElement)
			if (n.scrollTop > 0) return true;
		return false;
	}
</script>

{#if distance >= PULL_REFRESH / 2}
	<div
		class="pointer-events-none fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-50 flex justify-center"
		aria-hidden="true"
	>
		<span class="rounded-full border bg-popover px-3 py-1 text-sm text-popover-foreground shadow">
			{action === 'reload'
				? m.pwa_pull_reload()
				: action === 'refresh'
					? m.pwa_pull_refresh()
					: m.pwa_pull_more()}
		</span>
	</div>
{/if}
