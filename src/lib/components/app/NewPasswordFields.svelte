<script lang="ts">
	// A new password and its repetition, for every form that sets one. The two show and hide
	// together. The server compares them again (`confirm` beside `password`).
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		idPrefix = '',
		name = 'password',
		confirmName = 'confirm',
		label,
		help,
		errors,
		required = true,
		maxlength,
		password = $bindable(''),
		confirm = $bindable('')
	}: {
		idPrefix?: string;
		name?: string;
		confirmName?: string;
		label: string;
		help?: string;
		errors?: Record<string, string>;
		/** False where an empty password has a meaning of its own (one is made, or none is set). */
		required?: boolean;
		maxlength?: number;
		password?: string;
		confirm?: string;
	} = $props();
	let shown = $state(false);
</script>

<TextField
	id="{idPrefix}{name}"
	{name}
	type="password"
	autocomplete="new-password"
	{label}
	{help}
	error={errors?.[name]}
	bind:value={password}
	bind:shown
	{maxlength}
	{required}
/>
<TextField
	id="{idPrefix}{confirmName}"
	name={confirmName}
	type="password"
	autocomplete="new-password"
	label={m.password_again({ label })}
	error={errors?.[confirmName]}
	bind:value={confirm}
	bind:shown
	{maxlength}
	{required}
/>
