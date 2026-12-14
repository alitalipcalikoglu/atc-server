<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import * as m from '#lib/paraglide/messages.js';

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
		onsuccess?: (data: Data) => void;
		/** The controls; receives whether a request is running and a submit trigger. */
		children: Snippet<[{ busy: boolean; submit: () => void }]>;
	} = $props();

	let form: HTMLFormElement | undefined = $state();
	let busy = $state(false);
</script>

<form
	bind:this={form}
	method="POST"
	{action}
	use:enhance={() => {
		busy = true;
		return async ({ result, update }) => {
			busy = false;
			const data = result.type === 'success' ? result.data : undefined;
			await update({ reset: false });
			if (data?.ok) onsuccess?.(data);
			else toast.error(typeof data?.error === 'string' ? data.error : m.backup_error_invalid());
		};
	}}
>
	{#each Object.entries(fields) as [name, value] (name)}
		<input type="hidden" {name} {value} />
	{/each}
	{@render children({ busy, submit: () => form?.requestSubmit() })}
</form>
