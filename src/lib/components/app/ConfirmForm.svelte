<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import type { ActionOutcome } from '#lib/services.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';

	let {
		action,
		fields = {},
		label,
		title,
		description,
		confirmLabel,
		onresult,
		open = $bindable(false),
		trigger = true,
		icon,
		ghost = false
	}: {
		action: string;
		/** Hidden inputs submitted with the form. */
		fields?: Record<string, string>;
		label: string;
		title: string;
		description: string;
		confirmLabel: string;
		/** Called with the action result after the page data was updated. */
		onresult?: (result: ActionOutcome) => void;
		open?: boolean;
		trigger?: boolean;
		icon?: Snippet;
		ghost?: boolean;
	} = $props();

	let form: HTMLFormElement | undefined = $state();
</script>

<form
	bind:this={form}
	method="POST"
	{action}
	use:enhance={() =>
		async ({ result, update }) => {
			await update({ reset: false });
			onresult?.(result);
		}}
>
	{#each Object.entries(fields) as [name, value] (name)}
		<input type="hidden" {name} {value} />
	{/each}
	<ConfirmButton
		{label}
		{title}
		{description}
		{confirmLabel}
		bind:open
		{trigger}
		{icon}
		{ghost}
		onconfirm={() => form?.requestSubmit()}
	/>
</form>
