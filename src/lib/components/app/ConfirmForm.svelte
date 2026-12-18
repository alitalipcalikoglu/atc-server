<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { FormSubmit, PageSubmit } from '#lib/form-submit.svelte.js';
	import type { Done } from '#lib/row-actions.svelte.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';

	let {
		action,
		fields = {},
		label,
		title,
		description,
		confirmLabel,
		done,
		failed,
		open = $bindable(false),
		trigger = true,
		icon,
		iconComponent,
		ghost = false,
		neutral = false
	}: {
		action: string;
		/** Hidden inputs submitted with the form. */
		fields?: Record<string, string>;
		label: string;
		title: string;
		description: string;
		confirmLabel: string;
		/**
		 * What a success says, as a toast; called before the page data is fetched again, which may
		 * remove this very form. Without `done` and `failed` the answer is in the page's `form`.
		 */
		done?: Done;
		/** Shows the error somewhere else than in a toast. */
		failed?: (error: string, data: Record<string, unknown> | undefined) => void;
		open?: boolean;
		trigger?: boolean;
		icon?: Snippet;
		iconComponent?: Component;
		ghost?: boolean;
		/** See ConfirmButton: a ghost icon in the text colour. */
		neutral?: boolean;
	} = $props();

	let form: HTMLFormElement | undefined = $state();
	const own = new FormSubmit({
		refresh: 'always',
		onok: (data) => {
			const text = done?.(data);
			if (text) toast.success(text);
		},
		onerror: (error, data) => (failed ? failed(error, data) : toast.error(error))
	});
	const inPage = new PageSubmit();
	const send = $derived(done || failed ? own : inPage);
</script>

<form bind:this={form} method="POST" {action} use:enhance={(input) => send.enhance(input)}>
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
		{iconComponent}
		{ghost}
		{neutral}
		onconfirm={() => form?.requestSubmit()}
	/>
</form>
