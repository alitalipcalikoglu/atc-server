<script lang="ts">
	import { showsActions } from '#lib/may-change.js';
	// "Ekle" of a record list: at the end of the list header, after search and refresh. It says what it
	// adds: a plus alone was looked for by those who came the first time. On a phone the icon stays.
	// It opens a dialog or leads to a form, so its label ends with "…".
	import PlusIcon from '@lucide/svelte/icons/plus';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';

	let {
		label,
		href,
		onclick,
		disabled = false,
		testid
	}: {
		label: string;
		href?: string;
		onclick?: () => void;
		disabled?: boolean;
		testid?: string;
	} = $props();
</script>

{#if showsActions()}
	<LoadingButton
		variant="secondary"
		class="tap max-md:size-9 max-md:px-0"
		{href}
		{onclick}
		{disabled}
		type="button"
		aria-label={label}
		title={label}
		data-testid={testid}
	>
		<PlusIcon />
		<span class="max-md:hidden">{label}</span>
	</LoadingButton>
{/if}
