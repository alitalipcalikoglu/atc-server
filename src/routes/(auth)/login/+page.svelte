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
</script>

<PageTitle section={m.auth_login_title()} />

<AuthCard title={m.auth_login_title()} description={m.auth_login_description()}>
	<form
		method="POST"
		class="flex flex-col gap-4"
		use:enhance={() => {
			busy = true;
			return async ({ update }) => {
				await update({ reset: false });
				busy = false;
			};
		}}
	>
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
			<LoadingButton type="submit" loading={busy}>
				{busy ? m.auth_login_submitting() : m.auth_login_submit()}
			</LoadingButton>
		</div>
	</form>
</AuthCard>
