<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { FormSubmit } from '#lib/form-submit.svelte.js';

	type Data = Record<string, unknown>;

	let {
		action,
		fields = {},
		onsuccess,
		children
	}: {
		/** Form action URL. */
		action: string;
		/** Hidden inputs submitted with the form. */
		fields?: Record<string, string>;
		/** Runs before the page data is fetched again: read the answer, not the page. */
		onsuccess?: (data: Data) => void;
		/** The controls; receives whether a request is running and a submit trigger. */
		children: Snippet<[{ busy: boolean; submit: () => void }]>;
	} = $props();

	let form: HTMLFormElement | undefined = $state();
	const send = new FormSubmit({
		refresh: 'always',
		onok: (data) => onsuccess?.(data),
		onerror: (error) => toast.error(error)
	});
</script>

<form bind:this={form} method="POST" {action} use:enhance={send.enhance}>
	{#each Object.entries(fields) as [name, value] (name)}
		<input type="hidden" {name} {value} />
	{/each}
	{@render children({ busy: send.busy, submit: () => form?.requestSubmit() })}
</form>
