<script lang="ts">
	// A new password and its repetition, for every form that sets one.
	import TextField from '#lib/components/app/TextField.svelte';

	let {
		idPrefix = '',
		label,
		confirmLabel,
		help,
		errors,
		password = $bindable(''),
		confirm = $bindable('')
	}: {
		idPrefix?: string;
		label: string;
		confirmLabel: string;
		help: string;
		errors?: Record<string, string>;
		password?: string;
		confirm?: string;
	} = $props();
</script>

<TextField
	id="{idPrefix}password"
	name="password"
	type="password"
	autocomplete="new-password"
	{label}
	{help}
	error={errors?.password}
	bind:value={password}
	required
/>
<TextField
	id="{idPrefix}confirm"
	name="confirm"
	type="password"
	autocomplete="new-password"
	label={confirmLabel}
	error={errors?.confirm}
	bind:value={confirm}
	required
/>
