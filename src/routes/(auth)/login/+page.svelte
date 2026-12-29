<script lang="ts">
	import { enhance } from '$app/forms';
	import AuthCard from '#lib/components/app/AuthCard.svelte';
	import PasskeyLogin from '#lib/components/account/PasskeyLogin.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import Disclosure from '#lib/components/app/Disclosure.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import { PageSubmit } from '#lib/form-submit.svelte.js';

	let { data, form }: PageProps = $props();
	const send = new PageSubmit();
</script>

<PageTitle section={m.auth_login_title()} />

<AuthCard title={m.auth_login_title()} description={m.auth_login_description()}>
	<form method="POST" class="flex flex-col gap-4" use:enhance={send.enhance}>
		{#if data.moved && !form?.error}
			<Notice tone="warn" testid="login-moved" title={m.auth_login_moved_title()}>
				{m.auth_login_moved()}
			</Notice>
		{/if}
		<FormError message={form?.error} />
		<input type="hidden" name="next" value={data.next} />
		<TextField
			id="username"
			name="username"
			label={m.auth_username_label()}
			value={form?.values?.username ?? ''}
			autocomplete="username"
			autofocus
			required
		/>
		<TextField
			id="password"
			name="password"
			type="password"
			label={m.auth_password_label()}
			autocomplete="current-password"
			required
		/>
		<div>
			<LoadingButton type="submit" loading={send.busy}>
				{send.busy ? m.auth_login_submitting() : m.auth_login_submit()}
			</LoadingButton>
		</div>
	</form>
	{#if data.passkey}
		<PasskeyLogin next={data.next} />
	{/if}
	<Disclosure label={m.auth_login_forgot()} testid="login-forgot">
		<Muted>{m.auth_login_forgot_desc()}</Muted>
		<CommandBlock command="sudo atc recover password" label={m.command_copy()} />
	</Disclosure>
</AuthCard>
