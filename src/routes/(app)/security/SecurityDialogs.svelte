<script lang="ts">
	import KeyHowTo from './KeyHowTo.svelte';
	import KeyGenerated from './KeyGenerated.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import {
		MIN_PASSWORD_LENGTH,
		type ActiveSecurity,
		type JailView,
		type UserView
	} from '#lib/security.js';
	import { actionOptions, protoOptions, rootLoginLabel } from '#lib/security-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import { dialogsOf } from '#lib/dialogs.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import TimerResetIcon from '@lucide/svelte/icons/timer-reset';
	import { ruleLetsIn, ruleRefuses, UNDO_MINUTES, type UndoArea } from '#lib/shared/undo-rules.js';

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

	// add rule
	let newUser = $state('');
	let newPassword = $state('');
	let newConfirm = $state('');
	let ruleAction = $state('allow');
	let rulePort = $state('');
	let ruleProto = $state('tcp');
	let ruleFrom = $state('');
	let ruleComment = $state('');
	// password
	let password = $state('');
	let confirm = $state('');
	// key: pasted (manual) or made by the server (auto), whose private half is shown once
	const KEY_TABS = ['manual', 'auto'] as const;
	type KeyTab = (typeof KEY_TABS)[number];
	const keyTabLabels: Record<KeyTab, () => string> = {
		manual: m.security_key_tab_manual,
		auto: m.security_key_tab_auto
	};
	let keyText = $state('');
	let keyTab = $state<KeyTab>('manual');
	let generated = $state<{ fileName: string; privateKey: string } | null>(null);
	// ban
	let banIp = $state('');
	let banJail = $state('');

	// every opening starts with empty fields; only the dialog kind is tracked, so the page refresh
	// after a successful submit does not clear the values the success toast still names
	$effect(() => {
		const kind = active?.kind;
		untrack(() => {
			if (kind === 'addRule') {
				ruleAction = 'allow';
				rulePort = '';
				ruleProto = 'tcp';
				ruleFrom = '';
				ruleComment = '';
			}
			if (kind === 'password') {
				password = '';
				confirm = '';
			}
			if (kind === 'addKey') {
				keyText = '';
				keyTab = 'manual';
				generated = null;
			}
			if (kind === 'ban') {
				banIp = '';
				banJail = jails[0]?.name ?? '';
			}
		});
	});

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
	/** Saved, and what did not follow the change (said by the server) stays on screen as a warning. */
	const saved = (data: { warning?: unknown }, done: string) =>
		typeof data.warning === 'string'
			? toast.warning(data.warning, { duration: 30_000 })
			: toast.success(done);
</script>

<!-- a change that can shut somebody out goes back unless it is kept (shared/undo.ts) -->
{#snippet trialNote(area: UndoArea)}
	<Notice icon={TimerResetIcon} testid="undo-note">
		{m.security_undo_note({ minutes: UNDO_MINUTES[area] })}
	</Notice>
{/snippet}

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
		onsuccess={() =>
			toast.success(enable ? m.security_firewall_enabled() : m.security_firewall_disabled())}
	>
		{#if enable}{@render trialNote('firewall')}{/if}
	</FormDialog>
{:else if active?.kind === 'addRule'}
	<FormDialog
		bind:open={dialogs.addRule.open}
		title={m.security_rule_add_title()}
		description={m.security_rule_add_desc()}
		action={act('addRule')}
		submitLabel={m.security_rule_add_submit()}
		onsuccess={() => toast.success(m.security_rule_added({ port: rulePort }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<SelectField
				id="rule-action"
				name="action"
				label={m.security_field_action()}
				options={actionOptions()}
				bind:value={ruleAction}
				error={errors.action}
			/>
			<TextField
				id="rule-port"
				name="port"
				label={m.security_field_port()}
				help={m.security_field_port_help()}
				error={errors.port}
				bind:value={rulePort}
				required
			/>
			<SelectField
				id="rule-proto"
				name="proto"
				label={m.security_field_proto()}
				options={protoOptions()}
				bind:value={ruleProto}
				error={errors.proto}
			/>
			<TextField
				id="rule-from"
				name="from"
				label={m.security_field_from()}
				help={m.security_field_from_help()}
				error={errors.from}
				bind:value={ruleFrom}
			/>
			<TextField
				id="rule-comment"
				name="comment"
				label={m.security_field_comment()}
				help={m.security_field_comment_help()}
				error={errors.comment}
				maxlength={60}
				bind:value={ruleComment}
			/>
			{#if firewallOn && ruleRefuses(ruleAction)}{@render trialNote('firewall')}{/if}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'deleteRule'}
	{@const r = active.rule}
	<FormDialog
		bind:open={dialogs.deleteRule.open}
		danger
		title={m.security_rule_delete_title({ to: r.to })}
		description={r.coversSsh
			? m.security_rule_delete_ssh_desc({ port: sshPorts.join(', ') })
			: m.security_rule_delete_desc({ action: r.action.toLowerCase(), from: r.from })}
		action={act('deleteRule')}
		fields={{ action: r.action, to: r.to, from: r.from }}
		submitLabel={m.security_rule_delete_submit()}
		onsuccess={() => toast.success(m.security_rule_deleted({ to: r.to }))}
	>
		{#if ruleLetsIn(r.action)}{@render trialNote('firewall')}{/if}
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
		onsuccess={(data: { warning?: unknown }) => saved(data, m.security_ssh_saved())}
	>
		{#if trial}{@render trialNote('ssh')}{/if}
	</FormDialog>
{:else if active?.kind === 'addUser'}
	<FormDialog
		bind:open={dialogs.addUser.open}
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
			<div class="flex items-start gap-2">
				<Checkbox id="new-user-sudo" name="sudo" value="true" class="mt-0.5" />
				<div class="min-w-0">
					<Label for="new-user-sudo">{m.security_field_sudo()}</Label>
					<Muted>{m.security_field_sudo_help()}</Muted>
				</div>
			</div>
		{/snippet}
	</FormDialog>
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
			saved(data, m.security_user_deleted({ name: u.name }))}
	>
		<div class="flex items-center gap-2">
			<Checkbox id="delete-user-home" name="removeHome" value="1" />
			<Label for="delete-user-home">{m.security_field_remove_home()}</Label>
		</div>
	</FormDialog>
{:else if active?.kind === 'password'}
	{@const u = active.user}
	<FormDialog
		bind:open={dialogs.password.open}
		title={m.security_password_title({ name: u.name })}
		description={m.security_password_desc({ name: u.name })}
		action={act('password')}
		fields={{ name: u.name }}
		submitLabel={m.security_password_submit()}
		onsuccess={() => toast.success(m.security_password_done({ name: u.name }))}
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
	{@const u = active.user}
	<FormDialog
		bind:open={dialogs.addKey.open}
		size="md"
		title={m.security_key_add_title({ name: u.name })}
		description={m.security_key_add_desc({ name: u.name })}
		action={act(keyTab === 'manual' ? 'addKey' : 'generateKey')}
		fields={{ user: u.name }}
		submitLabel={keyTab === 'manual'
			? m.security_key_add_submit()
			: m.security_key_generate_submit()}
		keepOpen={keyTab === 'auto'}
		disabled={generated !== null}
		cancelLabel={generated ? m.job_close() : undefined}
		onsuccess={(d: Record<string, unknown>) => {
			if (keyTab === 'manual') {
				toast.success(m.security_key_added({ name: u.name }));
				return;
			}
			if (typeof d.fileName === 'string' && typeof d.privateKey === 'string')
				generated = { fileName: d.fileName, privateKey: d.privateKey };
			toast.success(m.security_key_generated({ name: u.name }));
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<!-- a made key stays alone on screen until the dialog closes: it is shown only once -->
			{#if generated}
				<KeyGenerated user={u.name} port={sshPorts[0] ?? null} {...generated} />
			{:else}
				<PageTabs
					tabs={KEY_TABS}
					labels={keyTabLabels}
					value={keyTab}
					onselect={(t: KeyTab) => (keyTab = t)}
				>
					{#snippet children(t: KeyTab)}
						{#if t === 'manual'}
							<KeyHowTo user={u.name} port={sshPorts[0] ?? null} />
							<div class="flex min-w-0 flex-col gap-1.5">
								<Label for="key-text">{m.security_field_key()}</Label>
								<Textarea
									id="key-text"
									name="key"
									rows={4}
									class="tap font-mono"
									required
									aria-invalid={errors.key ? true : undefined}
									bind:value={keyText}
								/>
								{#if errors.key}
									<p class="text-sm text-destructive">{errors.key}</p>
								{:else}
									<Muted>{m.security_field_key_help()}</Muted>
								{/if}
							</div>
						{:else}
							<p class="text-sm">{m.security_key_auto_intro({ name: u.name })}</p>
							<Muted>{m.security_key_auto_note()}</Muted>
						{/if}
					{/snippet}
				</PageTabs>
			{/if}
		{/snippet}
	</FormDialog>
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
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.security_f2b_job_install())}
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
		onsuccess={(data: { warning?: unknown }) => saved(data, m.security_f2b_config_saved())}
	/>
{:else if active?.kind === 'ban'}
	<FormDialog
		bind:open={dialogs.ban.open}
		title={m.security_ban_title()}
		description={m.security_ban_desc()}
		action={act('ban')}
		fields={{ unban: 'false' }}
		submitLabel={m.security_ban_submit()}
		onsuccess={() => toast.success(m.security_ban_done({ ip: banIp }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="ban-ip"
				name="ip"
				label={m.security_field_ip()}
				help={m.security_field_ip_help()}
				error={errors.ip}
				bind:value={banIp}
				required
			/>
			{#if jails.length > 1}
				<SelectField
					id="ban-jail"
					name="jail"
					label={m.security_field_jail()}
					options={jails.map((j) => ({ value: j.name, label: j.name }))}
					bind:value={banJail}
					error={errors.jail}
				/>
			{:else}
				<input type="hidden" name="jail" value={banJail} />
			{/if}
		{/snippet}
	</FormDialog>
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

<Dialog.Root bind:open={keysOpen.open}>
	<Dialog.Content data-testid="keys-dialog">
		{#if keysOf}
			{@const u = keysOf}
			<Dialog.Header>
				<Dialog.Title>{m.security_keys_title({ name: u.name })}</Dialog.Title>
				<Dialog.Description>{m.security_keys_desc()}</Dialog.Description>
			</Dialog.Header>
			{#if u.keyList.length === 0}
				<Muted data-testid="keys-empty">
					{m.security_keys_empty()}
				</Muted>
			{:else}
				{#snippet keyCell(k: Key)}
					<div class="flex flex-wrap items-center gap-2">
						<StatusBadge tone="muted" text={m.security_key_type({ type: k.type, bits: k.bits })} />
						<span class="text-sm break-all">{k.comment}</span>
					</div>
					<code class="text-sm break-all">{k.fingerprint}</code>
				{/snippet}
				<RecordTable
					label={m.security_keys_list({ name: u.name })}
					items={u.keyList}
					rowKey={(k: Key) => k.fingerprint}
					row={() => ({ 'data-testid': 'key-row' })}
					columns={[{ label: m.security_col_key(), main: true, wrap: true, cell: keyCell }]}
				>
					{#snippet actions(k: Key)}
						<DangerIconButton
							label={m.security_key_remove_label({ fingerprint: k.fingerprint })}
							onclick={() => (active = { kind: 'removeKey', user: u, key: k })}
						/>
					{/snippet}
				</RecordTable>
			{/if}
			<Dialog.Footer>
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
					{/snippet}
				</Dialog.Close>
				<Button class="tap" onclick={() => (active = { kind: 'addKey', user: u })}>
					{m.security_key_add()}
				</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
