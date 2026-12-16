<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import type { ActiveSecurity, SshView } from '#lib/security.js';
	import { rootLoginOptions } from '#lib/security-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import { syncForm } from '#lib/form-sync.svelte.js';

	let { ssh, active = $bindable(null) }: { ssh: SshView; active: ActiveSecurity } = $props();

	let port = $state('');
	let root = $state('');
	// a saved change (or another tab's edit) refreshes the form from the server
	syncForm(
		() => ({ port: String(ssh.port), root: ssh.permitRootLogin }),
		(s) => {
			port = s.port;
			root = s.root;
		}
	);
	const changed = $derived(port !== String(ssh.port) || root !== ssh.permitRootLogin);

	function review(event: SubmitEvent): void {
		event.preventDefault();
		active = {
			kind: 'ssh',
			fields: {
				port,
				permitRootLogin: root,
				passwordAuthentication: String(ssh.passwordAuthentication)
			}
		};
	}
	// the toggle applies on change, after the confirm; port and root login stay as saved
	function togglePassword(value: boolean): void {
		active = {
			kind: 'ssh',
			fields: {
				port: String(ssh.port),
				permitRootLogin: ssh.permitRootLogin,
				passwordAuthentication: String(value)
			}
		};
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.security_ssh_title()}</h2></Card.Title>
		<Card.Description>{m.security_ssh_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<div class="divide-y">
			<SettingRow
				label={m.security_ssh_password()}
				description={ssh.sudoUsersWithKeys.length > 0
					? m.security_ssh_password_help({ users: ssh.sudoUsersWithKeys.join(', ') })
					: m.security_ssh_password_nokeys()}
			>
				{#snippet control()}
					<Switch
						bind:checked={() => ssh.passwordAuthentication, togglePassword}
						aria-label={m.security_ssh_password()}
					/>
				{/snippet}
			</SettingRow>
		</div>
		<form class="mt-4 flex flex-col gap-4" onsubmit={review} data-testid="ssh-form">
			<NumberField
				id="ssh-port"
				name="port"
				label={m.security_ssh_port()}
				help={m.security_ssh_port_help()}
				min={1}
				max={65535}
				bind:value={port}
				required
			/>
			<SelectField
				id="ssh-root"
				name="permitRootLogin"
				label={m.security_ssh_root()}
				help={m.security_ssh_root_help()}
				options={rootLoginOptions()}
				bind:value={root}
			/>
			<div>
				<Button type="submit" class="tap" disabled={!changed}>{m.security_ssh_save()}</Button>
			</div>
		</form>
	</Card.Content>
</Card.Root>
