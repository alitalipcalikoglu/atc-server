<script lang="ts">
	import { enhance } from '$app/forms';
	import { onMount } from 'svelte';
	import { readInvite } from '#lib/accounts.js';
	import AuthCard from '#lib/components/app/AuthCard.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { PageSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();

	const send = new PageSubmit();
	// the part after `#` is known to the browser alone; undefined until it was looked at
	let invite = $state<ReturnType<typeof readInvite>>();
	onMount(() => (invite = readInvite(location.hash)));
</script>

<PageTitle section={m.invite_title()} />

<AuthCard title={m.invite_title()} description={m.invite_desc()}>
	{#if invite === null}
		<Notice tone="err" title={m.invite_gone()} testid="invite-broken" />
	{:else if invite}
		<form method="POST" class="flex flex-col gap-4" use:enhance={send.enhance}>
			<input type="hidden" name="token" value={invite.token} />
			<FormError message={form?.fieldErrors._form} />
			<TextField
				id="username"
				name="username"
				label={m.auth_username_label()}
				help={m.invite_username_help()}
				value={invite.username}
				autocomplete="username"
				readonly
			/>
			<NewPasswordFields
				label={m.account_new_password_label()}
				confirmLabel={m.account_confirm_password_label()}
				help={m.account_password_help()}
				errors={form?.fieldErrors}
			/>
			<div>
				<LoadingButton type="submit" loading={send.busy}>{m.invite_submit()}</LoadingButton>
			</div>
		</form>
	{/if}
</AuthCard>
