<script lang="ts">
	import { begin } from '#lib/loading.svelte.js';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { Snippet } from 'svelte';

	let {
		error,
		fieldError,
		action,
		recovery = false,
		submitLabel,
		hidden,
		allowRecovery = true
	}: {
		error?: string;
		fieldError?: string;
		action?: string;
		recovery?: boolean;
		submitLabel: string;
		/** Extra hidden inputs (e.g. the `next` target). */
		hidden?: Snippet;
		allowRecovery?: boolean;
	} = $props();

	let busy = $state(false);
	const switchHref = $derived(
		recovery ? page.url.pathname + stripMode() : `${page.url.pathname}?${modeQuery('recovery')}`
	);

	function modeQuery(mode: string): string {
		const params = new SvelteURLSearchParams(page.url.search);
		params.set('mode', mode);
		return params.toString();
	}
	function stripMode(): string {
		const params = new SvelteURLSearchParams(page.url.search);
		params.delete('mode');
		const q = params.toString();
		return q ? `?${q}` : '';
	}
</script>

<form
	method="POST"
	{action}
	class="flex flex-col gap-4"
	use:enhance={() => {
		busy = true;
		const end = begin();
		return async ({ result, update }) => {
			end();
			// A successful verification lands on a fresh document: the target page (the terminal) may
			// carry a different Content-Security-Policy than this one, and a client-side navigation
			// would keep ours.
			if (result.type === 'redirect') {
				window.location.assign(result.location);
				return;
			}
			await update({ reset: false });
			busy = false;
		};
	}}
>
	<FormError message={error} />
	{@render hidden?.()}
	{#if recovery}
		<TextField
			id="code"
			name="code"
			label={m.auth_recovery_code_label()}
			help={m.auth_recovery_code_help()}
			error={fieldError}
			autocomplete="off"
			maxlength={16}
			autofocus
			required
		/>
	{:else}
		<TextField
			id="code"
			name="code"
			label={m.auth_totp_code_label()}
			help={m.auth_totp_code_help()}
			error={fieldError}
			autocomplete="one-time-code"
			inputmode="numeric"
			maxlength={8}
			autofocus
			required
		/>
	{/if}
	<div class="flex flex-wrap items-center gap-2">
		<LoadingButton type="submit" loading={busy}>{submitLabel}</LoadingButton>
		{#if allowRecovery}
			<Button href={switchHref} variant="ghost" data-sveltekit-replacestate>
				{recovery ? m.auth_use_totp() : m.auth_use_recovery()}
			</Button>
		{/if}
	</div>
</form>
