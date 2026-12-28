<script lang="ts">
	import { enhance } from '$app/forms';
	import AuthCard from '#lib/components/app/AuthCard.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import { PageSubmit } from '#lib/form-submit.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';

	let { data, form }: PageProps = $props();

	const send = new PageSubmit();

	const titles = [m.setup_step_token_title, m.setup_step_account_title];
	const title = $derived(titles[data.step - 1]());
</script>

<PageTitle section="{m.setup_title()} · {title}" />

<AuthCard {title} description={m.setup_progress({ step: data.step, total: 2 })}>
	{#if data.tunnel}
		{@const { host, port } = data.tunnel}
		<Notice tone="warn" title={m.setup_plain_title()} testid="setup-plain">
			{m.setup_plain_desc({
				command: `ssh -L ${port}:127.0.0.1:${port} root@${host}`,
				address: `http://localhost:${port}/setup`
			})}
		</Notice>
	{/if}
	{#if data.step === 1}
		<Muted>{m.setup_token_intro()}</Muted>
		<CommandBlock command="sudo atc setup --print-setup-token" label={m.command_copy()} />
		<form method="POST" action="?/token" class="flex flex-col gap-4" use:enhance={send.enhance}>
			<FormError message={form?.error} />
			<TextField
				id="token"
				name="token"
				label={m.setup_token_label()}
				help={m.setup_token_help()}
				error={form?.fieldErrors?.token}
				autocomplete="off"
				autofocus
				required
			/>
			<div>
				<LoadingButton type="submit" loading={send.busy}>{m.action_continue()}</LoadingButton>
			</div>
		</form>
	{:else if data.step === 2}
		<form method="POST" action="?/account" class="flex flex-col gap-4" use:enhance={send.enhance}>
			<FormError message={form?.fieldErrors?._form} />
			<TextField
				id="username"
				name="username"
				label={m.auth_username_label()}
				help={m.account_username_help()}
				error={form?.fieldErrors?.username}
				value={form?.values?.username ?? ''}
				autocomplete="username"
				autofocus
				required
			/>
			<NewPasswordFields
				label={m.account_new_password_label()}
				confirmLabel={m.account_confirm_password_label()}
				help={m.account_password_help()}
				errors={form?.fieldErrors}
			/>
			<Muted>{m.setup_2fa_note()}</Muted>
			<div>
				<LoadingButton type="submit" loading={send.busy}>{m.setup_finish()}</LoadingButton>
			</div>
		</form>
	{/if}
</AuthCard>
