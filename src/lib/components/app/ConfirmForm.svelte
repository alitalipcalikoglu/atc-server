<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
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
		neutral = false,
		children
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
		/** Shown in the confirm dialog; values reach the form through `fields`. */
		children?: Snippet;
	} = $props();

	let form: HTMLFormElement | undefined = $state();
	// the confirm dialog waits for this: the post and the page refresh after it
	let ended: (() => void) | null = null;
	const onend = (): void => {
		ended?.();
		ended = null;
	};
	const own = new FormSubmit({
		refresh: 'always',
		onend,
		onok: (data) => {
			const text = done?.(data);
			if (text) toast.success(text);
		},
		onerror: (error, data) => (failed ? failed(error, data) : toast.error(error))
	});
	const inPage = new PageSubmit({ onend });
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
		{children}
		onconfirm={() =>
			new Promise<void>((resolve) => {
				if (!form) return resolve();
				ended = resolve;
				form.requestSubmit();
			})}
	/>
</form>
