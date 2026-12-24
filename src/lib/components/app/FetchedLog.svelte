<script lang="ts">
	// The log of a finished run in a window: fetched when the window opens for `of`, shown in the
	// log pane; a fetch that failed is said, with a way to ask again.
	import { untrack } from 'svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import type { FetchedLog } from '#lib/fetch-log.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		of,
		load,
		label,
		loadingText,
		emptyText,
		keepEmptyLines = true,
		text = $bindable(''),
		class: klass
	}: {
		/** Whose log it is; nothing is fetched while it is null. */
		of: number | null;
		load: (of: number) => Promise<FetchedLog>;
		label: string;
		loadingText: string;
		/** What the pane says when the log came and holds nothing. */
		emptyText?: string;
		keepEmptyLines?: boolean;
		/** The text that came, for what reads it beside the pane. */
		text?: string;
		class?: string;
	} = $props();

	let got = $state<({ of: number } & FetchedLog) | null>(null);
	let asking = $state(false);

	function ask(): void {
		const whose = of;
		got = null;
		text = '';
		if (whose === null) return;
		asking = true;
		void load(whose).then((r) => {
			if (of !== whose) return;
			asking = false;
			got = { of: whose, ...r };
			text = r.text;
		});
	}
	$effect(() => {
		void of;
		untrack(ask);
	});
	const rows = $derived(
		(got && got.of === of ? got.text.split('\n') : [])
			.map((line, id) => ({ id, text: line }))
			.filter((r) => keepEmptyLines || r.text !== '')
	);
</script>

{#if got?.error}
	<FormError title={m.log_fetch_failed_title()} message={got.error} />
	<div>
		<LoadingButton variant="outline" class="tap" loading={asking} onclick={ask}>
			{m.error_page_retry()}
		</LoadingButton>
	</div>
{:else}
	<LogView {rows} {label} empty={got === null ? loadingText : emptyText} class={klass} />
{/if}
