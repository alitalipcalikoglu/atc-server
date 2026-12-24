<script lang="ts">
	// Compact search box for a card header: visually hidden label, search icon, clears with Escape.
	// What is typed goes into the address as `q` after a short pause (the list starts from
	// `addressQuery()`), without a navigation: nothing is loaded again.
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { withQuery } from '#lib/address-query.js';
	import SearchIcon from '@lucide/svelte/icons/search';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';

	let {
		id,
		name = 'q',
		label,
		count = 1,
		value = $bindable(''),
		address = true
	}: {
		id: string;
		name?: string;
		label: string;
		/** Records in the list: an empty list has no search box. */
		count?: number;
		value?: string;
		/** False in a dialog and where the list is searched on the server (`UrlSearch`). */
		address?: boolean;
	} = $props();

	$effect(() => {
		if (!address) return;
		const typed = value;
		const timer = setTimeout(() => {
			const next = withQuery(location.href, typed);
			if (next !== null) void replaceState(next, page.state);
		}, 300);
		return () => clearTimeout(timer);
	});
</script>

{#if count > 0}
	<div class="relative min-w-0 flex-1 basis-40 sm:w-64 sm:flex-none">
		<Label for={id} class="sr-only">{label}</Label>
		<SearchIcon
			class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
			aria-hidden="true"
		/>
		<Input {id} {name} type="search" class="tap pl-8" placeholder={label} bind:value />
	</div>
{/if}
