<script lang="ts">
	// The state of sending the audit log elsewhere, and the window that sets it up.
	import {
		SYSLOG_TLS_PORT,
		type AuditExportKind,
		type AuditExportView
	} from '#lib/audit-export.js';
	import { act } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	let { sending }: { sending: AuditExportView | null } = $props();

	const kinds = [
		{ value: 'syslog', label: m.audit_export_kind_syslog() },
		{ value: 'https', label: m.audit_export_kind_https() }
	];
	const target = $derived(
		sending?.kind === 'https' ? sending.url : `${sending?.host}:${sending?.port}`
	);
	const stands = $derived.by(() => {
		if (!sending) return m.audit_export_off();
		if (sending.error)
			return m.audit_export_waits({ target, count: sending.waiting, error: sending.error });
		return m.audit_export_on({ target, time: sending.at ? formatDateTime(sending.at) : '—' });
	});

	const says = $derived(
		sending?.lost ? `${stands} ${m.audit_export_lost({ count: sending.lost })}` : stands
	);

	let open = $state(false);
	let kind = $state<string>('syslog' satisfies AuditExportKind);
	let url = $state('');
	let host = $state('');
	let port = $state(String(SYSLOG_TLS_PORT));
	let tls = $state(true);
	let ca = $state('');
	let allowPrivate = $state(false);
	function setUp() {
		kind = sending?.kind ?? 'syslog';
		url = sending?.url ?? '';
		host = sending?.host ?? '';
		port = String(sending?.port ?? SYSLOG_TLS_PORT);
		tls = sending?.tls ?? true;
		ca = sending?.ca ?? '';
		allowPrivate = sending?.allowPrivate ?? false;
		open = true;
	}
</script>

<div data-testid="audit-export-row">
	<SettingRow label={m.audit_export_label()} description={says}>
		{#snippet badge()}
			{#if sending}
				<StatusBadge
					tone={sending.error ? 'warn' : 'ok'}
					text={sending.error ? m.audit_export_state_wait() : m.audit_export_state_on()}
				/>
			{/if}
		{/snippet}
		{#snippet control()}
			<Button variant="secondary" class="tap" onclick={setUp}>{m.audit_export_set()}</Button>
			{#if sending?.hasToken}
				<ConfirmForm
					action={act('auditExportDropToken')}
					label={m.audit_export_drop_token()}
					title={m.audit_export_drop_token_title()}
					description={m.audit_export_drop_token_desc()}
					confirmLabel={m.audit_export_drop_token()}
				/>
			{/if}
			{#if sending}
				<ConfirmForm
					action={act('auditExportStop')}
					label={m.audit_export_stop()}
					title={m.audit_export_stop_title()}
					description={m.audit_export_stop_desc()}
					confirmLabel={m.audit_export_stop_confirm()}
				/>
			{/if}
		{/snippet}
	</SettingRow>
</div>

<FormDialog
	bind:open
	title={m.audit_export_title()}
	description={m.audit_export_desc()}
	action={act('auditExportSave')}
	submitLabel={m.audit_export_save()}
	size="md"
>
	{#snippet children(errors: Record<string, string>)}
		<SelectField
			id="audit-export-kind"
			name="kind"
			label={m.audit_export_kind()}
			options={kinds}
			bind:value={kind}
		/>
		{#if kind === 'https'}
			<TextField
				id="audit-export-url"
				name="url"
				label={m.audit_export_url()}
				help={m.audit_export_url_help()}
				error={errors.url}
				maxlength={2000}
				required
				bind:value={url}
			/>
			<SecretField
				id="audit-export-token"
				name="token"
				label={m.audit_export_token()}
				help={m.audit_export_token_help()}
				error={errors.token}
				isSet={(sending?.hasToken ?? false) && sending?.url === url}
			/>
		{:else}
			<div class="grid gap-4 sm:grid-cols-[1fr_8rem]">
				<TextField
					id="audit-export-host"
					name="host"
					label={m.audit_export_host()}
					error={errors.host}
					maxlength={253}
					required
					bind:value={host}
				/>
				<NumberField
					id="audit-export-port"
					name="port"
					label={m.audit_export_port()}
					error={errors.port}
					min={1}
					max={65535}
					bind:value={port}
				/>
			</div>
			<input type="hidden" name="tls" value={String(tls)} />
			<SwitchField
				id="audit-export-tls"
				label={m.audit_export_tls()}
				help={m.audit_export_tls_help()}
				bind:checked={tls}
			/>
			{#if tls}
				<TextareaField
					id="audit-export-ca"
					name="ca"
					label={m.audit_export_ca()}
					help={m.audit_export_ca_help()}
					error={errors.ca}
					rows={3}
					mono
					plain
					bind:value={ca}
				/>
			{/if}
		{/if}
		<input type="hidden" name="allowPrivate" value={String(allowPrivate)} />
		<SwitchField
			id="audit-export-private"
			label={m.audit_export_private()}
			help={m.audit_export_private_help()}
			bind:checked={allowPrivate}
		/>
	{/snippet}
</FormDialog>
