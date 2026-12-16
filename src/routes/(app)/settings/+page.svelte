<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import XIcon from '@lucide/svelte/icons/x';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import ComboboxField from '#lib/components/app/ComboboxField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import LocaleSwitch from '#lib/components/app/LocaleSwitch.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ThemeToggle from '#lib/components/app/ThemeToggle.svelte';
	import DependenciesTab from './DependenciesTab.svelte';
	import MaintenanceTab from './MaintenanceTab.svelte';
	import UpdatesTab from './UpdatesTab.svelte';
	import { CLOCKS, DATE_STYLES, formatInstant, SAMPLE_INSTANT } from '#lib/datetime.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';

	let { data, form }: PageProps = $props();

	const TABS = [
		'general',
		'account',
		'security',
		'maintenance',
		'dependencies',
		'updates'
	] as const;
	type Tab = (typeof TABS)[number];

	const tab = $derived.by((): Tab => {
		const t = page.url.searchParams.get('tab');
		return TABS.find((x) => x === t) ?? 'general';
	});
	const tabLabels: Record<Tab, () => string> = {
		general: m.settings_tab_general,
		account: m.settings_tab_account,
		security: m.settings_tab_security,
		maintenance: m.settings_tab_maintenance,
		dependencies: m.settings_tab_dependencies,
		updates: m.settings_tab_updates
	};

	let saving = $state(false);
	let savingUsername = $state(false);
	let savingPassword = $state(false);
	const usernameForm = $derived(form?.kind === 'username' ? form : undefined);
	const passwordForm = $derived(form?.kind === 'password' ? form : undefined);
	const codesForm = $derived(form?.kind === 'codes' ? form : undefined);
	const totpForm = $derived(form?.kind === 'totp' ? form : undefined);
	let totpBusy = $state(false);
	const totpSubmit = () => {
		totpBusy = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			totpBusy = false;
		};
	};
	const sessionsForm = $derived(form?.kind === 'sessions' ? form : undefined);
	const nameForm = $derived(form?.kind === 'name' ? form : undefined);
	const nameValue = $derived(nameForm?.values?.appName ?? data.appName);
	const nameError = $derived(nameForm?.fieldErrors?.appName);
	const formError = $derived(nameForm?.fieldErrors?._form);

	// date/time display: the form keeps typed values on an error, otherwise shows the saved ones
	let savingDateTime = $state(false);
	const dtForm = $derived(form?.kind === 'datetime' ? form : undefined);
	const maintenanceForm = $derived(form?.kind === 'maintenance' ? form : undefined);
	const zoneValue = $derived(dtForm?.values?.zone ?? data.dateTime.zone);
	const styleValue = $derived(
		DATE_STYLES.find((s) => s === dtForm?.values?.dateStyle) ?? data.dateTime.dateStyle
	);
	const clockValue = $derived(
		CLOCKS.find((c) => c === dtForm?.values?.clock) ?? data.dateTime.clock
	);
	const zoneOpts = $derived(data.zones.map((z) => ({ value: z, label: z })));
	const styleLabels = {
		ymd: m.settings_datetime_style_ymd,
		dmy: m.settings_datetime_style_dmy,
		dmy_slash: m.settings_datetime_style_dmy_slash,
		mdy: m.settings_datetime_style_mdy
	} as const;
	const styleOpts = DATE_STYLES.map((s) => ({
		value: s,
		label: styleLabels[s]({
			example: formatInstant(SAMPLE_INSTANT, { zone: 'UTC', dateStyle: s, clock: '24' }).split(
				' '
			)[0]
		})
	}));
	const clockOpts = CLOCKS.map((c) => ({
		value: c,
		label: (c === '24' ? m.settings_datetime_clock_24 : m.settings_datetime_clock_12)({
			example: formatInstant(
				SAMPLE_INSTANT,
				{ zone: 'UTC', dateStyle: 'ymd', clock: c },
				{ timeOnly: true }
			)
		})
	}));

	type Session = PageProps['data']['sessions'][number];
</script>

{#snippet deviceCell(s: Session)}
	<div class="flex flex-wrap items-center gap-2">
		<span>
			{s.device
				? m.sessions_device({ browser: s.device.browser, os: s.device.os })
				: m.sessions_device_unknown()}
		</span>
		{#if s.id === data.currentSessionId}
			<StatusBadge tone="info" text={m.sessions_current()} />
		{/if}
	</div>
{/snippet}

<PageTitle section="{m.nav_settings()} · {tabLabels[tab]()}" />

<PageHeader title={m.nav_settings()} />

<PageTabs tabs={TABS} labels={tabLabels} value={tab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'general'}
			<CardGrid>
				<div class="flex min-w-0 flex-col gap-section">
					<SectionCard
						title={m.settings_general_title()}
						description={m.settings_general_description()}
					>
						<form
							method="POST"
							action="?tab=general&/saveName"
							class="flex flex-col gap-4"
							use:enhance={() => {
								saving = true;
								return async ({ update }) => {
									await update({ reset: false });
									saving = false;
								};
							}}
						>
							<FormError message={formError} />
							{#if nameForm?.saved}
								<Alert.Root role="status">
									<CircleCheckIcon />
									<Alert.Title>{m.settings_app_name_saved()}</Alert.Title>
								</Alert.Root>
							{/if}
							<TextField
								id="appName"
								name="appName"
								label={m.settings_app_name_label()}
								help={m.settings_app_name_help()}
								error={nameError}
								value={nameValue}
								required
							/>
							<div>
								<LoadingButton type="submit" loading={saving}>
									{saving ? m.action_saving() : m.action_save()}
								</LoadingButton>
							</div>
						</form>
					</SectionCard>
					<SectionCard
						title={m.settings_appearance_title()}
						description={m.settings_appearance_description()}
						layout="rows"
					>
						<SettingRow label={m.theme_label()} description={m.settings_theme_description()}>
							{#snippet control()}<ThemeToggle />{/snippet}
						</SettingRow>
						<SettingRow label={m.locale_label()} description={m.settings_locale_description()}>
							{#snippet control()}<LocaleSwitch />{/snippet}
						</SettingRow>
					</SectionCard>
				</div>
				<SectionCard
					title={m.settings_datetime_title()}
					description={m.settings_datetime_description()}
				>
					<form
						method="POST"
						action="?tab=general&/saveDateTime"
						class="flex flex-col gap-4"
						use:enhance={() => {
							savingDateTime = true;
							return async ({ update }) => {
								await update({ reset: false });
								savingDateTime = false;
							};
						}}
					>
						<FormError message={dtForm?.fieldErrors?._form} />
						{#if dtForm?.saved}
							<Alert.Root role="status">
								<CircleCheckIcon />
								<Alert.Title>{m.settings_datetime_saved()}</Alert.Title>
							</Alert.Root>
						{/if}
						<ComboboxField
							id="dt-zone"
							name="zone"
							label={m.settings_datetime_zone()}
							help={m.settings_datetime_zone_help()}
							options={zoneOpts}
							placeholder={m.server_settings_timezone_search()}
							emptyText={m.server_settings_timezone_empty()}
							value={zoneValue}
							error={dtForm?.fieldErrors?.zone}
						/>
						<SelectField
							id="dt-style"
							name="dateStyle"
							label={m.settings_datetime_style()}
							options={styleOpts}
							value={styleValue}
						/>
						<SelectField
							id="dt-clock"
							name="clock"
							label={m.settings_datetime_clock()}
							options={clockOpts}
							value={clockValue}
						/>
						<div>
							<LoadingButton type="submit" loading={savingDateTime}>
								{savingDateTime ? m.action_saving() : m.action_save()}
							</LoadingButton>
						</div>
					</form>
				</SectionCard>
			</CardGrid>
		{:else if t === 'account'}
			<CardGrid>
				<SectionCard
					title={m.settings_username_title()}
					description={m.settings_username_description()}
				>
					<form
						method="POST"
						action="?tab=account&/changeUsername"
						class="flex flex-col gap-4"
						use:enhance={() => {
							savingUsername = true;
							return async ({ update }) => {
								await update({ reset: false });
								savingUsername = false;
							};
						}}
					>
						{#if usernameForm?.saved}
							<Alert.Root role="status">
								<CircleCheckIcon />
								<Alert.Title>{m.settings_username_saved()}</Alert.Title>
							</Alert.Root>
						{/if}
						<TextField
							id="username"
							name="username"
							label={m.auth_username_label()}
							help={m.account_username_help()}
							error={usernameForm?.fieldErrors?.username}
							value={usernameForm?.values?.username ?? data.account.username}
							autocomplete="username"
							required
						/>
						<div>
							<LoadingButton type="submit" loading={savingUsername}>
								{savingUsername ? m.action_saving() : m.action_save()}
							</LoadingButton>
						</div>
					</form>
				</SectionCard>
				<SectionCard
					title={m.settings_password_title()}
					description={m.settings_password_description()}
				>
					<form
						method="POST"
						action="?tab=account&/changePassword"
						class="flex flex-col gap-4"
						use:enhance={() => {
							savingPassword = true;
							return async ({ update }) => {
								await update();
								savingPassword = false;
							};
						}}
					>
						<FormError message={passwordForm?.fieldErrors?._form} />
						{#if passwordForm?.saved}
							<Alert.Root role="status">
								<CircleCheckIcon />
								<Alert.Title>{m.settings_password_saved()}</Alert.Title>
							</Alert.Root>
						{/if}
						<TextField
							id="current"
							name="current"
							type="password"
							label={m.account_current_password_label()}
							error={passwordForm?.fieldErrors?.current}
							autocomplete="current-password"
							required
						/>
						<TextField
							id="password"
							name="password"
							type="password"
							label={m.account_new_password_label()}
							help={m.account_password_help()}
							error={passwordForm?.fieldErrors?.password}
							autocomplete="new-password"
							required
						/>
						<TextField
							id="confirm"
							name="confirm"
							type="password"
							label={m.account_confirm_password_label()}
							error={passwordForm?.fieldErrors?.confirm}
							autocomplete="new-password"
							required
						/>
						<div>
							<LoadingButton type="submit" loading={savingPassword}>
								{savingPassword ? m.action_saving() : m.settings_password_submit()}
							</LoadingButton>
						</div>
					</form>
				</SectionCard>
			</CardGrid>
		{:else if t === 'security'}
			<SectionCard
				title={m.settings_security_title()}
				description={m.settings_security_description()}
				layout="rows"
			>
				<SettingRow label={m.settings_2fa_label()} description={m.settings_2fa_description()}>
					{#snippet badge()}
						<span data-testid="totp-state">
							<StatusBadge
								tone={data.security.totpEnabled ? 'ok' : 'warn'}
								text={data.security.totpEnabled ? m.status_enabled() : m.status_disabled()}
							/>
						</span>
					{/snippet}
					{#snippet control()}
						<div class="flex flex-wrap items-center justify-end gap-2" data-testid="totp-row">
							{#if data.security.totpEnabled}
								<ConfirmForm
									action="?tab=security&/totpDisable"
									label={m.settings_2fa_disable_action()}
									title={m.settings_2fa_disable_title()}
									description={m.settings_2fa_disable_description({
										count: data.security.recoveryRemaining
									})}
									confirmLabel={m.settings_2fa_disable_confirm()}
								/>
							{:else}
								<form method="POST" action="?tab=security&/totpBegin" use:enhance={totpSubmit}>
									<LoadingButton type="submit" variant="secondary" loading={totpBusy}>
										{m.settings_2fa_enable_action()}
									</LoadingButton>
								</form>
							{/if}
						</div>
					{/snippet}
				</SettingRow>
				{#if data.security.totpEnabled}
					<SettingRow
						label={m.settings_recovery_label()}
						description={m.settings_recovery_description({
							count: data.security.recoveryRemaining
						})}
					>
						{#snippet control()}
							<ConfirmForm
								action="?tab=security&/regenerateCodes"
								label={m.settings_recovery_action()}
								title={m.settings_recovery_confirm_title()}
								description={m.settings_recovery_confirm_description({
									count: data.security.recoveryRemaining
								})}
								confirmLabel={m.settings_recovery_confirm()}
							/>
						{/snippet}
					</SettingRow>
				{/if}
			</SectionCard>
			{#if totpForm?.disabled}
				<Alert.Root role="status">
					<CircleCheckIcon />
					<Alert.Title>{m.settings_2fa_disabled()}</Alert.Title>
				</Alert.Root>
			{:else if totpForm?.error}
				<div><FormError message={totpForm.error} /></div>
			{/if}
			{#if totpForm?.secret}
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
						{@html totpForm.qrSvg}
					</div>
					<TextField
						id="totp-secret"
						name="secret-shown"
						label={m.totp_secret_label()}
						help={m.totp_secret_help()}
						value={totpForm.secret}
						readonly
					/>
					<form
						method="POST"
						action="?tab=security&/totpEnable"
						class="flex flex-col gap-4"
						use:enhance={totpSubmit}
					>
						<input type="hidden" name="secret" value={totpForm.secret} />
						<TextField
							id="totp-code"
							name="code"
							label={m.auth_totp_code_label()}
							help={m.auth_totp_code_help()}
							error={totpForm.fieldErrors?.code}
							autocomplete="one-time-code"
							inputmode="numeric"
							maxlength={8}
							required
						/>
						<div>
							<LoadingButton type="submit" loading={totpBusy}>
								{m.totp_verify_submit()}
							</LoadingButton>
						</div>
					</form>
				</SectionCard>
			{/if}
			{#if codesForm?.codes}
				<SectionCard
					title={codesForm.enabled ? m.settings_2fa_enabled_title() : m.settings_new_codes_title()}
					description={m.settings_new_codes_description()}
				>
					<ul
						class="grid grid-cols-2 gap-2 rounded-md border p-3 font-mono text-sm"
						data-testid="recovery-codes"
					>
						{#each codesForm.codes as code (code)}
							<li>{code}</li>
						{/each}
					</ul>
				</SectionCard>
			{/if}
			<SectionCard
				title={m.settings_sessions_title()}
				description={m.settings_sessions_description()}
				layout="stack"
			>
				{#snippet tools()}
					<RefreshButton scope="settings" />
					{#if data.sessions.length > 1}
						<ConfirmForm
							action="?tab=security&/revokeOthers"
							iconComponent={LogOutIcon}
							label={m.sessions_revoke_others()}
							title={m.sessions_revoke_others_title()}
							description={m.sessions_revoke_others_description({
								count: data.sessions.length - 1
							})}
							confirmLabel={m.sessions_revoke_confirm()}
						/>
					{/if}
				{/snippet}

				<FormError message={sessionsForm?.error} />
				{#if sessionsForm?.revoked !== undefined}
					<Alert.Root role="status">
						<CircleCheckIcon />
						<Alert.Title>{m.sessions_revoked({ count: sessionsForm.revoked })}</Alert.Title>
					</Alert.Root>
				{/if}
				<RecordTable
					label={m.settings_sessions_title()}
					items={data.sessions}
					rowKey={(s: Session) => s.id}
					columns={[
						{ label: m.sessions_col_device(), main: true, cell: deviceCell },
						{ label: m.sessions_col_ip(), hideBelow: 'md', text: (s: Session) => s.ip ?? '—' },
						{
							label: m.sessions_col_created(),
							hideBelow: 'lg',
							text: (s: Session) => formatDateTime(s.createdAt)
						},
						{
							label: m.sessions_col_last_seen(),
							text: (s: Session) => formatDateTime(s.lastSeenAt)
						}
					]}
				>
					{#snippet actions(s: Session)}
						{#if s.id !== data.currentSessionId}
							<ConfirmForm
								action="?tab=security&/revokeSession"
								fields={{ id: s.id }}
								label={m.sessions_revoke()}
								title={m.sessions_revoke_title()}
								description={m.sessions_revoke_description({
									device: s.device
										? m.sessions_device({ browser: s.device.browser, os: s.device.os })
										: m.sessions_device_unknown(),
									ip: s.ip ?? '—'
								})}
								confirmLabel={m.sessions_revoke_confirm()}
							>
								{#snippet icon()}<XIcon />{/snippet}
							</ConfirmForm>
						{/if}
					{/snippet}
				</RecordTable>
			</SectionCard>
		{:else if t === 'maintenance'}
			{#if data.maintenance}
				<MaintenanceTab
					values={data.maintenance.values}
					status={data.maintenance.status}
					logs={data.maintenance.logs}
					restores={data.maintenance.restores}
					form={maintenanceForm}
				/>
			{/if}
		{:else if t === 'dependencies'}
			{#if data.dependencies}
				<DependenciesTab data={data.dependencies} />
			{:else if tab === 'dependencies'}
				<FormError message={m.deps_unavailable()} />
			{/if}
		{:else if t === 'updates'}
			{#if data.updates}
				<UpdatesTab data={data.updates} />
			{/if}
		{/if}
	{/snippet}
</PageTabs>
