<script lang="ts">
	import { enhance } from '$app/forms';
	import AuthCard from '#lib/components/app/AuthCard.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let busy = $state(false);
	const submit = () => {
		busy = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			busy = false;
		};
	};

	const titles = [m.setup_step_token_title, m.setup_step_account_title];
	const title = $derived(titles[data.step - 1]());
</script>

<PageTitle section="{m.setup_title()} · {title}" />

<AuthCard {title} description={m.setup_progress({ step: data.step, total: 2 })}>
	{#if data.step === 1}
		<p class="text-sm text-muted-foreground">{m.setup_token_intro()}</p>
		<form method="POST" action="?/token" class="flex flex-col gap-4" use:enhance={submit}>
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
				<LoadingButton type="submit" loading={busy}>{m.action_continue()}</LoadingButton>
			</div>
		</form>
	{:else if data.step === 2}
		<form method="POST" action="?/account" class="flex flex-col gap-4" use:enhance={submit}>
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
			<TextField
				id="password"
				name="password"
				type="password"
				label={m.account_new_password_label()}
				help={m.account_password_help()}
				error={form?.fieldErrors?.password}
				autocomplete="new-password"
				required
			/>
			<TextField
				id="confirm"
				name="confirm"
				type="password"
				label={m.account_confirm_password_label()}
				error={form?.fieldErrors?.confirm}
				autocomplete="new-password"
				required
			/>
			<p class="text-sm text-muted-foreground">{m.setup_2fa_note()}</p>
			<div>
				<LoadingButton type="submit" loading={busy}>{m.setup_finish()}</LoadingButton>
			</div>
		</form>
	{/if}
</AuthCard>
