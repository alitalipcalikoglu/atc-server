<script lang="ts">
	import { enhance } from '$app/forms';
	import AuthCard from '#lib/components/app/AuthCard.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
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

	const titles = [
		m.setup_step_token_title,
		m.setup_step_account_title,
		m.setup_step_totp_title,
		m.setup_step_codes_title
	];
	const title = $derived(titles[data.step - 1]());
</script>

<PageTitle section="{m.setup_title()} · {title}" />

<AuthCard {title} description={m.setup_progress({ step: data.step, total: 4 })}>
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
			<div>
				<LoadingButton type="submit" loading={busy}>{m.action_continue()}</LoadingButton>
			</div>
		</form>
	{:else if data.step === 3}
		<p class="text-sm text-muted-foreground">{m.setup_totp_intro()}</p>
		{#if data.qrSvg}
			<div
				class="mx-auto size-48 overflow-hidden rounded-md border"
				role="img"
				aria-label={m.setup_totp_qr_label()}
				data-testid="totp-qr"
			>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- SVG generated server-side from our own otpauth URI -->
				{@html data.qrSvg}
			</div>
		{/if}
		<TextField
			id="secret"
			name="secret"
			label={m.setup_totp_secret_label()}
			help={m.setup_totp_secret_help()}
			value={data.secret ?? ''}
			readonly
		/>
		<form method="POST" action="?/totp" class="flex flex-col gap-4" use:enhance={submit}>
			<TextField
				id="code"
				name="code"
				label={m.auth_totp_code_label()}
				help={m.auth_totp_code_help()}
				error={form?.fieldErrors?.code}
				autocomplete="one-time-code"
				inputmode="numeric"
				maxlength={8}
				required
			/>
			<div>
				<LoadingButton type="submit" loading={busy}>{m.setup_totp_submit()}</LoadingButton>
			</div>
		</form>
	{:else}
		<p class="text-sm text-muted-foreground">{m.setup_codes_intro()}</p>
		<ul
			class="grid grid-cols-2 gap-2 rounded-md border p-3 font-mono text-sm"
			data-testid="recovery-codes"
		>
			{#each data.recoveryCodes ?? [] as code (code)}
				<li>{code}</li>
			{/each}
		</ul>
		<form method="POST" action="?/finish" class="flex flex-col gap-4" use:enhance={submit}>
			<div class="flex min-h-9 items-center gap-2">
				<Checkbox id="saved" name="saved" value="yes" />
				<Label for="saved">{m.setup_codes_confirm()}</Label>
			</div>
			{#if form?.fieldErrors?.saved}
				<p class="text-sm text-destructive">{form.fieldErrors.saved}</p>
			{/if}
			<div>
				<LoadingButton type="submit" loading={busy}>{m.setup_finish()}</LoadingButton>
			</div>
		</form>
	{/if}
</AuthCard>
