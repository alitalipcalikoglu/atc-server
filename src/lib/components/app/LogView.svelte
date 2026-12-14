<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';

	let {
		rows,
		follow = false,
		label,
		class: className = 'max-h-96'
	}: { rows: readonly LogRow[]; follow?: boolean; label: string; class?: string } = $props();

	let box: HTMLDivElement | undefined = $state();
	let paused = $state(false);

	const atEnd = (el: HTMLElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < 24;

	function onscroll(): void {
		if (follow && box) paused = !atEnd(box);
	}

	async function toEnd(): Promise<void> {
		await tick();
		if (box) box.scrollTop = box.scrollHeight;
	}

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
		{#each rows as row (row.id)}
			<div
				data-testid="log-row"
				class={[
					'flex min-w-0 gap-x-2 py-0.5 font-mono text-sm',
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
