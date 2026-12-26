<script lang="ts">
	// A new account of the server.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import { MIN_PASSWORD_LENGTH } from '#lib/security.js';

	let {
		open = $bindable(false)
	}: {
		open?: boolean;
	} = $props();

	let newUser = $state('');
	let newPassword = $state('');
	let newConfirm = $state('');
</script>

<FormDialog
	bind:open
	title={m.security_user_add_title()}
	description={m.security_user_add_desc()}
	action={act('addUser')}
	submitLabel={m.security_user_add_submit()}
	onsuccess={(data: Record<string, unknown>) =>
		toast.success(m.security_user_added({ name: String(data.name) }))}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="new-user-name"
			name="name"
			label={m.security_field_username()}
			help={m.security_field_username_help()}
			error={errors.name}
			bind:value={newUser}
			required
		/>
		<NewPasswordFields
			idPrefix="new-user-"
			label={m.security_field_password()}
			confirmLabel={m.security_field_password_confirm()}
			help={m.security_field_password_help({ min: MIN_PASSWORD_LENGTH })}
			{errors}
			bind:password={newPassword}
			bind:confirm={newConfirm}
		/>
		<CheckboxField
			id="new-user-sudo"
			name="sudo"
			value="true"
			label={m.security_field_sudo()}
			help={m.security_field_sudo_help()}
		/>
	{/snippet}
</FormDialog>
