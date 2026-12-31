<script lang="ts">
	// One rule of a site that is written as text: redirects by path, response headers, addresses.
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import { toast } from '#lib/toast.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { Snippet } from 'svelte';

	let {
		open = $bindable(false),
		title,
		description,
		action,
		name,
		label,
		help,
		saved,
		done,
		mono = true,
		note
	}: {
		open?: boolean;
		title: string;
		description: string;
		/** The form action that saves it. */
		action: string;
		/** The posted field; its id is `rules-<name>`. */
		name: string;
		label: string;
		help: string;
		/** What is saved now: the window starts from it at every opening. */
		saved: string;
		/** Said when it is saved. */
		done: string;
		mono?: boolean;
		/** Beside the field, e.g. what may be named in it. */
		note?: Snippet;
	} = $props();

	let value = $state('');
	whenOpened(
		() => open,
		() => (value = saved)
	);
</script>

<FormDialog
	bind:open
	{title}
	{description}
	action={act(action)}
	submitLabel={m.action_save()}
	onsuccess={() => {
		open = false;
		toast.success(done);
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id={`rules-${name}`}
			{name}
			{label}
			{help}
			error={errors[name]}
			rows={6}
			{mono}
			bind:value
		/>
		{@render note?.()}
	{/snippet}
</FormDialog>
