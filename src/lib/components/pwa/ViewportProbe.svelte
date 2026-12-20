<script lang="ts">
	// A measuring aid for the installed app on phones: the heights the browser reports, the edges of
	// the menu and the dimming, and what is drawn at the bottom of the screen. Five taps on the
	// version in the menu turn it on and off (kept for the session); nobody sees it otherwise.
	import { onMount, untrack } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { on = $bindable(false) }: { on?: boolean } = $props();
	let rows = $state<[string, string][]>([]);
	let dvh = $state<HTMLDivElement>();
	let svh = $state<HTMLDivElement>();
	let lvh = $state<HTMLDivElement>();
	let safe = $state<HTMLDivElement>();

	const KEY = 'atc-viewport-probe';
	let read = false;
	onMount(() => {
		on = sessionStorage.getItem(KEY) === '1';
		read = true;
	});
	$effect(() => {
		const now = on;
		// not before the stored choice was read
		if (read) sessionStorage.setItem(KEY, now ? '1' : '0');
	});

	const box = (sel: string) => document.querySelector(sel)?.getBoundingClientRect();
	const at = (x: number, y: number) => {
		const el = document.elementFromPoint(x, y);
		if (!el) return '∅';
		const slot = el.getAttribute('data-slot');
		return `${el.tagName.toLowerCase()}${slot ? `[${slot}]` : ''} ${String(el.className).slice(0, 40)}`;
	};
	function measure(): void {
		const root = document.documentElement;
		const css = getComputedStyle(root);
		const s = safe ? getComputedStyle(safe) : null;
		const sheet = box('[data-slot="sheet-content"]');
		const dim = box('[data-slot="sheet-overlay"]');
		const vv = window.visualViewport;
		const w = window.innerWidth / 2;
		rows = [
			['inner', `${window.innerWidth}×${window.innerHeight}`],
			['outer', `${window.outerWidth}×${window.outerHeight}`],
			['screen', `${screen.width}×${screen.height}`],
			['visual', vv ? `${Math.round(vv.height)} @${Math.round(vv.offsetTop)}` : '∅'],
			['--app-h', css.getPropertyValue('--app-h') || '∅'],
			['client', `${root.clientHeight} / body ${document.body.scrollHeight}`],
			[
				'dvh svh lvh',
				`${dvh?.offsetHeight ?? 0} ${svh?.offsetHeight ?? 0} ${lvh?.offsetHeight ?? 0}`
			],
			['safe t/b', s ? `${s.paddingTop} / ${s.paddingBottom}` : '∅'],
			['sheet', sheet ? `${Math.round(sheet.top)}→${Math.round(sheet.bottom)}` : '∅'],
			['dim', dim ? `${Math.round(dim.top)}→${Math.round(dim.bottom)}` : '∅'],
			['overflow', `${css.overflowY} / ${getComputedStyle(document.body).overflowY}`],
			['scrollY', String(Math.round(window.scrollY))],
			['at inner-4', at(w, window.innerHeight - 4)],
			['at screen-4', at(w, screen.height - 4)]
		];
	}
	$effect(() => {
		if (!on) return;
		untrack(measure);
		const timer = setInterval(measure, 500);
		return () => clearInterval(timer);
	});
</script>

{#if on}
	<div class="pointer-events-none invisible fixed top-0 left-0 h-dvh w-px" bind:this={dvh}></div>
	<div class="pointer-events-none invisible fixed top-0 left-0 h-svh w-px" bind:this={svh}></div>
	<div class="pointer-events-none invisible fixed top-0 left-0 h-lvh w-px" bind:this={lvh}></div>
	<div
		class="pointer-events-none invisible fixed top-0 left-0 w-px pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
		bind:this={safe}
	></div>
	<!-- where the page thinks its bottom is: the viewport's (red) and the app height's (blue) -->
	<div class="pointer-events-none fixed inset-x-0 bottom-0 z-[100] h-1 bg-destructive"></div>
	<div
		class="pointer-events-none fixed inset-x-0 top-[calc(var(--app-h,100dvh)-4px)] z-[100] h-1 bg-primary"
	></div>
	<div
		class="pointer-events-none fixed top-1/3 right-2 z-[100] max-w-[90vw] rounded-md border bg-popover/90 p-2 font-mono text-xs text-popover-foreground shadow-lg"
		data-testid="viewport-probe"
		role="status"
		aria-label={m.viewport_probe()}
	>
		{#each rows as [k, v] (k)}
			<div class="flex gap-2"><span class="text-muted-foreground">{k}</span><span>{v}</span></div>
		{/each}
	</div>
{/if}
