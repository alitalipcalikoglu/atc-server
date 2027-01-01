<!-- Settings › Account: the user name and the password of the signed-in person. -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { PageSubmit } from '#lib/form-submit.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import type { PageProps } from './$types';

	let { data, form }: Pick<PageProps, 'data' | 'form'> = $props();

	const usernameSend = new PageSubmit();
	const passwordSend = new PageSubmit({ reset: true });
	const usernameForm = $derived(form?.kind === 'username' ? form : undefined);
	const passwordForm = $derived(form?.kind === 'password' ? form : undefined);
</script>

<CardGrid>
	<SectionCard title={m.settings_username_title()} description={m.settings_username_description()}>
		<form
			method="POST"
			action="?tab=account&/changeUsername"
			class="flex flex-col gap-4"
			use:enhance={usernameSend.enhance}
		>
			{#if usernameForm?.saved}
				<Notice tone="ok" title={m.settings_username_saved()} />
			{/if}
			<TextField
				id="username"
				name="username"
				label={m.auth_username_label()}
				help={m.account_username_help()}
				error={usernameForm?.fieldErrors?.username}
				value={usernameForm?.values?.username ?? data.account.username}
				autocomplete="username"
				required
			/>
			<div>
				<LoadingButton type="submit" loading={usernameSend.busy}>
					{usernameSend.busy ? m.action_saving() : m.action_save()}
				</LoadingButton>
			</div>
		</form>
	</SectionCard>
	<SectionCard
		title={m.settings_password_title()}
		description={data.account.passkeys
			? m.settings_password_description_passkeys()
			: m.settings_password_description()}
	>
		<form
			method="POST"
			action="?tab=account&/changePassword"
			class="flex flex-col gap-4"
			use:enhance={passwordSend.enhance}
		>
			<FormError message={passwordForm?.fieldErrors?._form} />
			{#if passwordForm?.saved}
				<Notice tone="ok" title={m.settings_password_saved()} />
			{/if}
			<TextField
				id="current"
				name="current"
				type="password"
				label={m.account_current_password_label()}
				error={passwordForm?.fieldErrors?.current}
				autocomplete="current-password"
				required
			/>
			<NewPasswordFields
				label={m.account_new_password_label()}
				help={m.account_password_help()}
				errors={passwordForm?.fieldErrors}
			/>
			<div>
				<LoadingButton type="submit" loading={passwordSend.busy}>
					{passwordSend.busy ? m.action_saving() : m.settings_password_submit()}
				</LoadingButton>
			</div>
		</form>
	</SectionCard>
</CardGrid>
