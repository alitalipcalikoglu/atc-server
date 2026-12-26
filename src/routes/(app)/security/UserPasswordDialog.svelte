<script lang="ts">
	// A new password for an account of the server.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import { MIN_PASSWORD_LENGTH, type UserView } from '#lib/security.js';

	let {
		open = $bindable(false),
		user
	}: {
		open?: boolean;
		user: UserView;
	} = $props();

	let password = $state('');
	let confirm = $state('');
</script>

<FormDialog
	bind:open
	title={m.security_password_title({ name: user.name })}
	description={m.security_password_desc({ name: user.name })}
	action={act('password')}
	fields={{ name: user.name }}
	submitLabel={m.security_password_submit()}
	onsuccess={() => toast.success(m.security_password_done({ name: user.name }))}
>
	{#snippet children(errors: Record<string, string>)}
		<NewPasswordFields
			idPrefix="user-"
			label={m.security_field_password()}
			confirmLabel={m.security_field_password_confirm()}
			help={m.security_field_password_help({ min: MIN_PASSWORD_LENGTH })}
			{errors}
			bind:password
			bind:confirm
		/>
	{/snippet}
</FormDialog>
