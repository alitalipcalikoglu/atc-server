<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import type { LogRow } from '#lib/services.js';

	let {
		rows,
		follow = false,
		label,
		empty,
		class: className = 'max-h-96'
	}: {
		rows: readonly LogRow[];
		follow?: boolean;
		label: string;
		/** Shown inside the pane while there are no rows, so nothing moves when they come. */ empty?: string;
		class?: string;
	} = $props();

	let box: HTMLDivElement | undefined = $state();
	let paused = $state(false);

	const atEnd = (el: HTMLElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < 24;

	/** Where the pane stood at the last look; plain values, nothing is drawn from them. */
	let top = 0;
	let height = 0;
	function look(el: HTMLElement): void {
		top = el.scrollTop;
		height = el.scrollHeight;
	}

	/**
	 * Only somebody who scrolls up pauses. The event comes after the frame: rows that came meanwhile,
	 * or a row that is taller once it is drawn, leave the pane short of the end without anybody having
	 * touched it, and it goes on to the end by itself.
	 */
	function onscroll(): void {
		if (!follow || !box) return;
		const up = box.scrollTop < top - 1 && box.scrollHeight >= height;
		look(box);
		if (atEnd(box)) paused = false;
		else if (up) paused = true;
		else if (!paused) void toEnd();
	}

	async function toEnd(): Promise<void> {
		await tick();
		if (!box) return;
		box.scrollTop = box.scrollHeight;
		look(box);
	}

	// Another log in the same pane starts at its end again: its rows are all newer than the last one's.
	let newest = -1;
	$effect(() => {
		const start = rows[0]?.id;
		const last = rows.at(-1)?.id ?? newest;
		if (start !== undefined && start > newest) paused = false;
		newest = last;
	});

	// Follow mode keeps the newest line in view until the user scrolls up.
	$effect(() => {
		void rows.length;
		if (!follow || !box) return;
		if (!untrack(() => paused)) void toEnd();
	});

	function resume(): void {
		paused = false;
		void toEnd();
	}
</script>

<div class="flex min-w-0 flex-col gap-2">
	{#if follow && paused}
		<div class="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
			<span role="status">{m.journal_paused()}</span>
			<Button variant="secondary" class="tap" onclick={resume}>{m.journal_resume()}</Button>
		</div>
	{/if}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		bind:this={box}
		{onscroll}
		role="log"
		aria-label={label}
		tabindex="0"
		data-testid="log-view"
		class={['min-h-32 overflow-auto rounded-md border bg-muted/30 p-2', className]}
	>
		{#if rows.length === 0 && empty}<Muted>{empty}</Muted>{/if}
		<!-- a pane holds up to a few thousand lines: rows out of view are kept out of layout and paint -->
		{#each rows as row (row.id)}
			<div
				data-testid="log-row"
				class={[
					'flex min-w-0 gap-x-2 py-0.5 font-mono text-sm [contain-intrinsic-size:auto_1.5rem] [content-visibility:auto]',
					row.tone === 'err' && 'text-destructive',
					row.tone === 'warn' && 'text-warning'
				]}
			>
				{#if row.time}
					<span class="shrink-0 text-muted-foreground">{row.time}</span>
				{/if}
				{#if row.source}
					<span class="hidden max-w-40 shrink-0 truncate text-muted-foreground sm:inline">
						{row.source}
					</span>
				{/if}
				<span class="min-w-0 break-words whitespace-pre-wrap">
					{#if row.prefix}<strong>{row.prefix}</strong>&nbsp;{/if}{row.text}
				</span>
			</div>
		{/each}
	</div>
</div>
