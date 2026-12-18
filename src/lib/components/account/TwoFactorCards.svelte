<script lang="ts">
	// Two-step sign-in of the signed-in account: the switch row, the QR setup and the recovery codes.
	// Settings › Security and the panel home's 2FA dialog show these same cards; they post to the
	// settings page's actions and keep the answers (secret, codes) themselves.
	import { enhance } from '$app/forms';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		security
	}: {
		security: { totpEnabled: boolean; recoveryRemaining: number };
	} = $props();

	const action = (name: string) => routeAction('/settings', name);

	let setup = $state<{ secret: string; qrSvg: string } | null>(null);
	let codes = $state<{ codes: string[]; enabled: boolean } | null>(null);
	let disabled = $state(false);

	const str = (v: unknown): string => (typeof v === 'string' ? v : '');
	const readCodes = (d: Record<string, unknown>): string[] =>
		Array.isArray(d.codes) ? d.codes.filter((c): c is string => typeof c === 'string') : [];

	const begin = new FormSubmit({
		onstart: () => {
			codes = null;
			disabled = false;
		},
		onok: (d) => (setup = { secret: str(d.secret), qrSvg: str(d.qrSvg) })
	});
	const verify = new FormSubmit({
		onok: (d) => {
			setup = null;
			codes = { codes: readCodes(d), enabled: true };
		}
	});
</script>

<div class="flex min-w-0 flex-col gap-section">
	<SectionCard
		title={m.settings_security_title()}
		description={m.settings_security_description()}
		layout="rows"
	>
		<SettingRow label={m.settings_2fa_label()} description={m.settings_2fa_description()}>
			{#snippet badge()}
				<span data-testid="totp-state">
					<StatusBadge
						tone={security.totpEnabled ? 'ok' : 'warn'}
						text={security.totpEnabled ? m.status_enabled() : m.status_disabled()}
					/>
				</span>
			{/snippet}
			{#snippet control()}
				<div class="flex flex-wrap items-center justify-end gap-2" data-testid="totp-row">
					{#if security.totpEnabled}
						<ConfirmForm
							action={action('totpDisable')}
							label={m.settings_2fa_disable_action()}
							title={m.settings_2fa_disable_title()}
							description={m.settings_2fa_disable_description({
								count: security.recoveryRemaining
							})}
							confirmLabel={m.settings_2fa_disable_confirm()}
							done={() => {
								codes = null;
								disabled = true;
							}}
						/>
					{:else}
						<form method="POST" action={action('totpBegin')} use:enhance={begin.enhance}>
							<LoadingButton type="submit" variant="secondary" loading={begin.busy}>
								{m.settings_2fa_enable_action()}
							</LoadingButton>
						</form>
					{/if}
				</div>
			{/snippet}
		</SettingRow>
		{#if security.totpEnabled}
			<SettingRow
				label={m.settings_recovery_label()}
				description={m.settings_recovery_description({
					count: security.recoveryRemaining
				})}
			>
				{#snippet control()}
					<ConfirmForm
						action={action('regenerateCodes')}
						label={m.settings_recovery_action()}
						title={m.settings_recovery_confirm_title()}
						description={m.settings_recovery_confirm_description({
							count: security.recoveryRemaining
						})}
						confirmLabel={m.settings_recovery_confirm()}
						done={(d: Record<string, unknown>) => {
							codes = { codes: readCodes(d), enabled: false };
						}}
					/>
				{/snippet}
			</SettingRow>
		{/if}
	</SectionCard>
	{#if disabled}
		<Notice tone="ok" title={m.settings_2fa_disabled()} />
	{:else if begin.error}
		<div><FormError message={begin.error} /></div>
	{/if}
	{#if setup}
		<SectionCard
			title={m.settings_2fa_setup_title()}
			description={m.totp_setup_intro()}
			layout="stack"
			data-testid="totp-setup"
		>
			<div
				class="mx-auto size-48 overflow-hidden rounded-md border"
				role="img"
				aria-label={m.totp_qr_label()}
				data-testid="totp-qr"
			>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- SVG generated server-side from our own otpauth URI -->
				{@html setup.qrSvg}
			</div>
			<TextField
				id="totp-secret"
				name="secret-shown"
				label={m.totp_secret_label()}
				help={m.totp_secret_help()}
				value={setup.secret}
				readonly
			/>
			<form
				method="POST"
				action={action('totpEnable')}
				class="flex flex-col gap-4"
				use:enhance={verify.enhance}
			>
				<FormError message={verify.fieldErrors.code ? undefined : (verify.error ?? undefined)} />
				<input type="hidden" name="secret" value={setup.secret} />
				<TextField
					id="totp-code"
					name="code"
					label={m.auth_totp_code_label()}
					help={m.auth_totp_code_help()}
					error={verify.fieldErrors.code}
					autocomplete="one-time-code"
					inputmode="numeric"
					maxlength={8}
					required
				/>
				<div>
					<LoadingButton type="submit" loading={verify.busy}>
						{m.totp_verify_submit()}
					</LoadingButton>
				</div>
			</form>
		</SectionCard>
	{/if}
	{#if codes}
		<SectionCard
			title={codes.enabled ? m.settings_2fa_enabled_title() : m.settings_new_codes_title()}
			description={m.settings_new_codes_description()}
		>
			<ul
				class="grid grid-cols-2 gap-2 rounded-md border p-3 font-mono text-sm"
				data-testid="recovery-codes"
			>
				{#each codes.codes as code (code)}
					<li>{code}</li>
				{/each}
			</ul>
		</SectionCard>
	{/if}
</div>
