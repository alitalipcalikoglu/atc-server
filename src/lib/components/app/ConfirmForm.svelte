<script lang="ts">
	import { enhance } from '$app/forms';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';

	let {
		action,
		fields = {},
		label,
		title,
		description,
		confirmLabel
	}: {
		action: string;
		/** Hidden inputs submitted with the form. */
		fields?: Record<string, string>;
		label: string;
		title: string;
		description: string;
		confirmLabel: string;
	} = $props();

	let form: HTMLFormElement | undefined = $state();
</script>

<form bind:this={form} method="POST" {action} use:enhance>
	{#each Object.entries(fields) as [name, value] (name)}
		<input type="hidden" {name} {value} />
	{/each}
	<ConfirmButton
		{label}
		{title}
		{description}
		{confirmLabel}
		onconfirm={() => form?.requestSubmit()}
	/>
</form>
