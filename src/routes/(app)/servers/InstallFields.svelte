<script lang="ts">
	// Where the new server is and how to sign in there. Once its key was shown, a changed address
	// asks for the key again: what was confirmed belongs to the address it was read from.
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	type HostKey = { key: string; fingerprint: string };
	let {
		hostKey = $bindable(null),
		host = $bindable(''),
		errors
	}: { hostKey: HostKey | null; host: string; errors: Record<string, string> } = $props();

	let port = $state('22');
	let login = $state('password');
	let domain = $state('');
	let insecure = $state(false);
	const moved = () => (hostKey = null);
	const file = $derived(
		{ 'ssh-ed25519': 'ed25519', 'ssh-rsa': 'rsa' }[hostKey?.key.split(' ')[0] ?? ''] ?? 'ecdsa'
	);
</script>

<TextField id="install-name" name="name" label={m.servers_name()} required error={errors.name} />
<TextField
	id="install-host"
	name="host"
	label={m.servers_ssh_host()}
	help={m.servers_ssh_host_help()}
	bind:value={() => host, (v) => ((host = v), moved())}
	required
	error={errors.host}
/>
<NumberField
	id="install-port"
	name="port"
	label={m.servers_ssh_port()}
	min={1}
	max={65535}
	bind:value={() => port, (v) => ((port = v), moved())}
	required
	error={errors.port}
/>
<TextField
	id="install-user"
	name="user"
	label={m.servers_ssh_user()}
	help={m.servers_ssh_user_help()}
	value="root"
	required
	error={errors.user}
/>
<SelectField
	id="install-login"
	name="login"
	label={m.servers_ssh_login()}
	options={[
		{ value: 'password', label: m.servers_ssh_password() },
		{ value: 'key', label: m.rdisk_auth_key() }
	]}
	bind:value={login}
/>
{#if login === 'password'}
	<SecretField
		id="install-password"
		name="password"
		label={m.servers_ssh_password()}
		required
		error={errors.password}
	/>
{:else}
	<TextareaField
		id="install-key"
		name="privateKey"
		label={m.servers_ssh_private_key()}
		help={m.servers_ssh_private_key_help()}
		rows={5}
		mono
		required
		error={errors.privateKey}
	/>
	<SecretField
		id="install-passphrase"
		name="passphrase"
		label={m.servers_ssh_passphrase()}
		help={m.servers_ssh_passphrase_help()}
	/>
{/if}
<TextField
	id="install-domain"
	name="domain"
	label={m.servers_install_domain()}
	help={m.servers_install_domain_help()}
	bind:value={domain}
	error={errors.domain}
/>
{#if !domain.trim()}
	<CheckboxField
		id="install-insecure"
		name="insecure"
		label={m.servers_insecure()}
		help={m.servers_insecure_help()}
		bind:checked={insecure}
	/>
{/if}
{#if hostKey}
	<input type="hidden" name="hostKey" value={hostKey.key} />
	<Notice tone="info">
		<div class="flex min-w-0 flex-col gap-2" data-testid="host-key">
			<p class="font-medium wrap-anywhere">
				{m.servers_install_fingerprint({ fingerprint: hostKey.fingerprint })}
			</p>
			<p>{m.servers_install_fingerprint_help()}</p>
			<CommandBlock
				command={`ssh-keygen -lf /etc/ssh/ssh_host_${file}_key.pub`}
				label={m.servers_install_fingerprint_copy()}
			/>
		</div>
	</Notice>
{/if}
