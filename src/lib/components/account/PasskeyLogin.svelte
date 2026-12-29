<script lang="ts">
	// The sign-in page's button for a passkey; shown when an account has one for this address.
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { href } from '#lib/href.js';
	import { usePasskey } from '#lib/passkeys.js';

	let { next }: { next: string } = $props();
	let busy = $state(false);
	let error = $state<string | null>(null);

	async function enter() {
		busy = true;
		error = null;
		const key = await usePasskey();
		if (!key.ok) {
			error = key.error;
			busy = false;
			return;
		}
		const answer = await fetch(href('/login/passkey'), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: `{"credential":${key.credential},"next":${JSON.stringify(next)}}`
		})
			.then((r) => r.json() as Promise<{ to?: string; error?: string }>)
			.catch(() => ({ to: undefined, error: undefined }));
		// (the whole page anew: everything it holds was drawn for nobody)
		if (answer.to) return window.location.assign(answer.to);
		error = answer.error ?? m.passkey_failed();
		busy = false;
	}
</script>

<FormError message={error ?? undefined} />
<div>
	<LoadingButton variant="outline" loading={busy} onclick={enter}>
		{m.auth_login_passkey()}
	</LoadingButton>
</div>
