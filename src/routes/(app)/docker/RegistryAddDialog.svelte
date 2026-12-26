<script lang="ts">
	// Signs the server in to an image registry.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';

	let { open = $bindable(false) }: { open?: boolean } = $props();
</script>

<FormDialog
	bind:open
	title={m.docker_registry_add_title()}
	description={m.docker_registry_add_desc()}
	action={act('addRegistry')}
	submitLabel={m.docker_registry_add_submit()}
	onsuccess={(data: Record<string, unknown>) =>
		toast.success(m.docker_registry_add_done({ host: String(data.host) }))}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="registry-host"
			name="host"
			label={m.docker_registry_field_host()}
			help={m.docker_registry_host_help()}
			error={errors.host}
			value="docker.io"
			required
		/>
		<TextField
			id="registry-user"
			name="user"
			label={m.docker_registry_field_user()}
			error={errors.user}
			required
		/>
		<SecretField
			id="registry-password"
			name="password"
			label={m.docker_registry_field_password()}
			help={m.docker_registry_password_help()}
			error={errors.password}
			isSet={false}
			required
		/>
	{/snippet}
</FormDialog>
