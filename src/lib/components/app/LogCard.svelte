<script lang="ts" generics="Row">
	// The card of a log that can be followed live: how many lines there are, the live switch, the
	// lines. The page of an app and the page of a container show this one part.
	import type { Snippet } from 'svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LiveLogSwitch from '#lib/components/app/LiveLogSwitch.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import type { LiveLog } from '#lib/live-log.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { RefreshScope } from '#lib/refresh.js';
	import type { LogRow } from '#lib/services.js';

	let {
		id,
		title,
		description,
		label,
		scope,
		log,
		rows,
		unread,
		empty,
		clear,
		filter
	}: {
		/** Id of the live switch, unique on the page. */
		id: string;
		title: string;
		description: string;
		/** What the pane of the lines is called. */
		label: string;
		scope: RefreshScope;
		log: LiveLog<Row>;
		rows: LogRow[];
		/** Said when the lines could not be loaded with the page. */
		unread?: string;
		empty: { title: string; description: string };
		/** The button that empties the log. */
		clear: Snippet;
		/** Which of the lines are shown, left of the switch. */
		filter?: Snippet;
	} = $props();
</script>

{#snippet count()}
	<Muted as="span" data-testid="logs-count">
		{m.journal_count({ count: rows.length })}
	</Muted>
{/snippet}

<SectionCard {title} {description} layout="stack">
	{#snippet tools()}
		<RefreshButton {scope} />
		{@render clear()}
	{/snippet}

	<FormError message={log.problem ?? unread} />
	<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
		{@render (filter ?? count)()}
		<LiveLogSwitch {id} bind:live={log.live} connected={log.connected} />
	</div>
	{#if filter}{@render count()}{/if}
	{#if rows.length === 0 && !log.live}
		<EmptyState {...empty} />
	{:else}
		<LogView {rows} follow {label} class="h-[60vh] min-h-64" />
	{/if}
</SectionCard>
