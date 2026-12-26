<script lang="ts">
	// The dialogs of the security page: the ones that only ask are here, one with fields is a component
	// of its own, whose fields start with it.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import UndoNote from './UndoNote.svelte';
	import { toastSaved } from '#lib/saved-toast.js';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import type { ActiveSecurity, JailView, UserView } from '#lib/security.js';
	import { actionLabel, placeLabel, rootLoginLabel } from '#lib/security-labels.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { ruleLetsIn } from '#lib/shared/undo-rules.js';
	import RuleAddDialog from './RuleAddDialog.svelte';
	import UserAddDialog from './UserAddDialog.svelte';
	import UserPasswordDialog from './UserPasswordDialog.svelte';
	import KeyAddDialog from './KeyAddDialog.svelte';
	import BanDialog from './BanDialog.svelte';
	import KeysDialog from './KeysDialog.svelte';

	let {
		active = $bindable(null),
		keysUser = $bindable(null),
		users = [],
		jails = [],
		sshPorts = [],
		firewallOn = false,
		onjob
	}: {
		active: ActiveSecurity;
		keysUser: string | null;
		users?: readonly UserView[];
		jails?: readonly JailView[];
		/** Every port sshd listens on; empty when the open tab does not read them. */
		sshPorts?: readonly number[];
		/** A rule refuses or lets in only while the firewall is on. */
		firewallOn?: boolean;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const keysOf = $derived(users.find((u) => u.name === keysUser) ?? null);
	const keysOpen = {
		get open() {
			return keysOf !== null;
		},
		set open(v: boolean) {
			if (!v) keysUser = null;
		}
	};

	type Key = UserView['keyList'][number];
</script>

{#if active?.kind === 'firewall'}
	{@const enable = active.enable}
	<FormDialog
		bind:open={dialogs.firewall.open}
		danger={!enable}
		title={enable ? m.security_firewall_enable_title() : m.security_firewall_disable_title()}
		description={enable
			? m.security_firewall_enable_desc({ port: sshPorts.join(', ') })
			: m.security_firewall_disable_desc()}
		action={act('firewall')}
		fields={{ active: String(enable) }}
		submitLabel={enable
			? m.security_firewall_enable_submit()
			: m.security_firewall_disable_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(data, enable ? m.security_firewall_enabled() : m.security_firewall_disabled())}
	>
		{#if enable}<UndoNote area="firewall" />{/if}
	</FormDialog>
{:else if active?.kind === 'addRule'}
	<RuleAddDialog bind:open={dialogs.addRule.open} {firewallOn} />
{:else if active?.kind === 'deleteRule'}
	{@const r = active.rule}
	<FormDialog
		bind:open={dialogs.deleteRule.open}
		danger
		title={m.security_rule_delete_title({ to: placeLabel(r.to) })}
		description={r.coversSsh
			? m.security_rule_delete_ssh_desc({ port: sshPorts.join(', ') })
			: m.security_rule_delete_desc({ action: actionLabel(r.action), from: placeLabel(r.from) })}
		action={act('deleteRule')}
		fields={{ action: r.action, to: r.to, from: r.from }}
		submitLabel={m.security_rule_delete_submit()}
		onsuccess={() => toast.success(m.security_rule_deleted({ to: placeLabel(r.to) }))}
	>
		{#if ruleLetsIn(r.action)}<UndoNote area="firewall" />{/if}
	</FormDialog>
{:else if active?.kind === 'ssh'}
	{@const f = active.fields}
	{@const trial = active.trial}
	<FormDialog
		bind:open={dialogs.ssh.open}
		title={m.security_ssh_confirm_title()}
		description={m.security_ssh_confirm_desc({
			port: f.port,
			root: rootLoginLabel(f.permitRootLogin),
			password: f.passwordAuthentication === 'true' ? m.security_state_on() : m.security_state_off()
		})}
		action={act('ssh')}
		fields={f}
		submitLabel={m.security_ssh_confirm_submit()}
		onsuccess={(data: Record<string, unknown>) => toastSaved(data, m.security_ssh_saved())}
	>
		{#if trial}<UndoNote area="ssh" />{/if}
	</FormDialog>
{:else if active?.kind === 'addUser'}
	<UserAddDialog bind:open={dialogs.addUser.open} />
{:else if active?.kind === 'deleteUser'}
	{@const u = active.user}
	<FormDialog
		bind:open={dialogs.deleteUser.open}
		danger
		title={m.security_user_delete_title({ name: u.name })}
		description={m.security_user_delete_desc({ name: u.name })}
		action={act('deleteUser')}
		fields={{ name: u.name }}
		submitLabel={m.security_user_delete_submit()}
		onsuccess={(data: { warning?: unknown }) =>
			toastSaved(data, m.security_user_deleted({ name: u.name }))}
	>
		<CheckboxField id="delete-user-home" name="removeHome" label={m.security_field_remove_home()} />
	</FormDialog>
{:else if active?.kind === 'password'}
	<UserPasswordDialog bind:open={dialogs.password.open} user={active.user} />
{:else if active?.kind === 'sudo'}
	{@const u = active.user}
	{@const grant = active.sudo}
	<FormDialog
		bind:open={dialogs.sudo.open}
		danger={!grant}
		title={grant
			? m.security_sudo_grant_title({ name: u.name })
			: m.security_sudo_revoke_title({ name: u.name })}
		description={grant
			? m.security_sudo_grant_desc({ name: u.name })
			: m.security_sudo_revoke_desc({ name: u.name })}
		action={act('sudo')}
		fields={{ name: u.name, sudo: String(grant) }}
		submitLabel={grant ? m.security_sudo_grant_submit() : m.security_sudo_revoke_submit()}
		onsuccess={() =>
			toast.success(
				grant
					? m.security_sudo_granted({ name: u.name })
					: m.security_sudo_revoked({ name: u.name })
			)}
	/>
{:else if active?.kind === 'addKey'}
	<KeyAddDialog bind:open={dialogs.addKey.open} user={active.user} {sshPorts} />
{:else if active?.kind === 'removeKey'}
	{@const u = active.user}
	{@const k = active.key}
	<FormDialog
		bind:open={dialogs.removeKey.open}
		danger
		title={m.security_key_remove_title({ name: u.name })}
		description={m.security_key_remove_desc({ fingerprint: k.fingerprint, name: u.name })}
		action={act('removeKey')}
		fields={{ user: u.name, fingerprint: k.fingerprint }}
		submitLabel={m.security_key_remove_submit()}
		onsuccess={() => toast.success(m.security_key_removed({ name: u.name }))}
	/>
{:else if active?.kind === 'f2bInstall'}
	<FormDialog
		bind:open={dialogs.f2bInstall.open}
		title={m.security_f2b_install_confirm_title()}
		description={m.security_f2b_install_confirm_desc()}
		action={act('f2bInstall')}
		submitLabel={m.security_f2b_install_submit()}
		onjob={(id: string) => onjob(id, m.security_f2b_job_install())}
	/>
{:else if active?.kind === 'f2bActive'}
	{@const enable = active.enable}
	<FormDialog
		bind:open={dialogs.f2bActive.open}
		danger={!enable}
		title={enable ? m.security_f2b_enable_title() : m.security_f2b_disable_title()}
		description={enable ? m.security_f2b_enable_desc() : m.security_f2b_disable_desc()}
		action={act('f2bActive')}
		fields={{ active: String(enable) }}
		submitLabel={enable ? m.security_f2b_enable_submit() : m.security_f2b_disable_submit()}
		onsuccess={() => toast.success(enable ? m.security_f2b_enabled() : m.security_f2b_disabled())}
	/>
{:else if active?.kind === 'f2bConfig'}
	{@const f = active.fields}
	<FormDialog
		bind:open={dialogs.f2bConfig.open}
		title={m.security_f2b_config_confirm_title()}
		description={[
			m.security_f2b_config_confirm_desc({
				maxretry: f.maxretry,
				findtime: f.findtime,
				bantime: f.bantime
			}),
			f.ignoreip
				? m.security_f2b_config_confirm_ignore({ list: f.ignoreip.split('\n').join(', ') })
				: ''
		]
			.filter(Boolean)
			.join(' ')}
		action={act('f2bConfig')}
		fields={f}
		submitLabel={m.security_f2b_config_confirm_submit()}
		onsuccess={(data: Record<string, unknown>) => toastSaved(data, m.security_f2b_config_saved())}
	/>
{:else if active?.kind === 'ban'}
	<BanDialog bind:open={dialogs.ban.open} {jails} />
{:else if active?.kind === 'unban'}
	{@const b = active}
	<FormDialog
		bind:open={dialogs.unban.open}
		title={m.security_unban_title({ ip: b.ip })}
		description={m.security_unban_desc({ jail: b.jail })}
		action={act('ban')}
		fields={{ ip: b.ip, jail: b.jail, unban: 'true' }}
		submitLabel={m.security_unban_submit()}
		onsuccess={() => toast.success(m.security_unban_done({ ip: b.ip }))}
	/>
{/if}

<KeysDialog
	bind:open={keysOpen.open}
	user={keysOf}
	onadd={(user: UserView) => (active = { kind: 'addKey', user })}
	onremove={(user: UserView, key: Key) => (active = { kind: 'removeKey', user, key })}
/>
