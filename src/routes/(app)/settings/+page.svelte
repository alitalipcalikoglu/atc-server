<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import XIcon from '@lucide/svelte/icons/x';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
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

	let { data, form }: PageProps = $props();

	const TABS = [
		'general',
		'account',
		'security',
		'sessions',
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
		sessions: m.settings_tab_sessions,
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

	function selectTab(value: string): void {
		const params = new SvelteURLSearchParams(page.url.search);
		params.set('tab', value);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${params.toString()}`, { reset: false });
	}
</script>

<PageTitle section="{m.nav_settings()} · {tabLabels[tab]()}" />

<PageHeader title={m.nav_settings()} />

<Tabs.Root value={tab} onValueChange={selectTab}>
	<TabList>
		{#each TABS as t (t)}
			<Tabs.Trigger value={t} class="tap h-9 flex-none">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>

	<Tabs.Content value="general">
		<CardGrid>
			<div class="flex min-w-0 flex-col gap-section">
				<Card.Root>
					<Card.Header>
						<Card.Title><h2>{m.settings_general_title()}</h2></Card.Title>
						<Card.Description>{m.settings_general_description()}</Card.Description>
					</Card.Header>
					<Card.Content>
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
					</Card.Content>
				</Card.Root>
				<Card.Root>
					<Card.Header>
						<Card.Title><h2>{m.settings_appearance_title()}</h2></Card.Title>
						<Card.Description>{m.settings_appearance_description()}</Card.Description>
					</Card.Header>
					<Card.Content class="divide-y">
						<SettingRow label={m.theme_label()} description={m.settings_theme_description()}>
							{#snippet control()}<ThemeToggle />{/snippet}
						</SettingRow>
						<SettingRow label={m.locale_label()} description={m.settings_locale_description()}>
							{#snippet control()}<LocaleSwitch />{/snippet}
						</SettingRow>
					</Card.Content>
				</Card.Root>
			</div>
			<Card.Root>
				<Card.Header>
					<Card.Title><h2>{m.settings_datetime_title()}</h2></Card.Title>
					<Card.Description>{m.settings_datetime_description()}</Card.Description>
				</Card.Header>
				<Card.Content>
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
				</Card.Content>
			</Card.Root>
		</CardGrid>
	</Tabs.Content>

	<Tabs.Content value="account">
		<CardGrid>
			<Card.Root>
				<Card.Header>
					<Card.Title><h2>{m.settings_username_title()}</h2></Card.Title>
					<Card.Description>{m.settings_username_description()}</Card.Description>
				</Card.Header>
				<Card.Content>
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
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Header>
					<Card.Title><h2>{m.settings_password_title()}</h2></Card.Title>
					<Card.Description>{m.settings_password_description()}</Card.Description>
				</Card.Header>
				<Card.Content>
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
				</Card.Content>
			</Card.Root>
		</CardGrid>
	</Tabs.Content>

	<Tabs.Content value="security">
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.settings_security_title()}</h2></Card.Title>
				<Card.Description>{m.settings_security_description()}</Card.Description>
			</Card.Header>
			<Card.Content class="divide-y">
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
			</Card.Content>
		</Card.Root>
		{#if totpForm?.disabled}
			<Alert.Root role="status" class="mt-section">
				<CircleCheckIcon />
				<Alert.Title>{m.settings_2fa_disabled()}</Alert.Title>
			</Alert.Root>
		{:else if totpForm?.error}
			<div class="mt-section"><FormError message={totpForm.error} /></div>
		{/if}
		{#if totpForm?.secret}
			<Card.Root class="mt-section" data-testid="totp-setup">
				<Card.Header>
					<Card.Title><h2>{m.settings_2fa_setup_title()}</h2></Card.Title>
					<Card.Description>{m.totp_setup_intro()}</Card.Description>
				</Card.Header>
				<Card.Content class="flex flex-col gap-4">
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
				</Card.Content>
			</Card.Root>
		{/if}
		{#if codesForm?.codes}
			<Card.Root class="mt-section">
				<Card.Header>
					<Card.Title>
						<h2>
							{codesForm.enabled ? m.settings_2fa_enabled_title() : m.settings_new_codes_title()}
						</h2>
					</Card.Title>
					<Card.Description>{m.settings_new_codes_description()}</Card.Description>
				</Card.Header>
				<Card.Content>
					<ul
						class="grid grid-cols-2 gap-2 rounded-md border p-3 font-mono text-sm"
						data-testid="recovery-codes"
					>
						{#each codesForm.codes as code (code)}
							<li>{code}</li>
						{/each}
					</ul>
				</Card.Content>
			</Card.Root>
		{/if}
	</Tabs.Content>

	<Tabs.Content value="sessions">
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.settings_sessions_title()}</h2></Card.Title>
				<Card.Description>{m.settings_sessions_description()}</Card.Description>
				<Card.Action class="flex flex-wrap items-center justify-end gap-2">
					<RefreshButton scope="settings" />
					{#if data.sessions.length > 1}
						<ConfirmForm
							action="?tab=sessions&/revokeOthers"
							iconComponent={LogOutIcon}
							label={m.sessions_revoke_others()}
							title={m.sessions_revoke_others_title()}
							description={m.sessions_revoke_others_description({
								count: data.sessions.length - 1
							})}
							confirmLabel={m.sessions_revoke_confirm()}
						/>
					{/if}
				</Card.Action>
			</Card.Header>
			<Card.Content class="flex flex-col gap-4">
				<FormError message={sessionsForm?.error} />
				{#if sessionsForm?.revoked !== undefined}
					<Alert.Root role="status">
						<CircleCheckIcon />
						<Alert.Title>{m.sessions_revoked({ count: sessionsForm.revoked })}</Alert.Title>
					</Alert.Root>
				{/if}
				<Table.Root>
					<Table.Caption class="sr-only">{m.settings_sessions_title()}</Table.Caption>
					<Table.Header>
						<Table.Row>
							<Table.Head>{m.sessions_col_device()}</Table.Head>
							<Table.Head class="hidden md:table-cell">{m.sessions_col_ip()}</Table.Head>
							<Table.Head class="hidden lg:table-cell">{m.sessions_col_created()}</Table.Head>
							<Table.Head>{m.sessions_col_last_seen()}</Table.Head>
							<Table.Head><span class="sr-only">{m.sessions_col_actions()}</span></Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each data.sessions as s (s.id)}
							<Table.Row>
								<Table.Cell>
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
								</Table.Cell>
								<Table.Cell class="hidden md:table-cell">{s.ip ?? '—'}</Table.Cell>
								<Table.Cell class="hidden lg:table-cell">{formatDateTime(s.createdAt)}</Table.Cell>
								<Table.Cell>{formatDateTime(s.lastSeenAt)}</Table.Cell>
								<Table.Cell>
									{#if s.id !== data.currentSessionId}
										<ConfirmForm
											action="?tab=sessions&/revokeSession"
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
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</Card.Content>
		</Card.Root>
	</Tabs.Content>

	<Tabs.Content value="maintenance" class="flex flex-col gap-section">
		{#if data.maintenance}
			<MaintenanceTab
				values={data.maintenance.values}
				status={data.maintenance.status}
				logs={data.maintenance.logs}
				restores={data.maintenance.restores}
				form={maintenanceForm}
			/>
		{/if}
	</Tabs.Content>

	<Tabs.Content value="dependencies" class="flex flex-col gap-section">
		{#if data.dependencies}
			<DependenciesTab data={data.dependencies} />
		{:else if tab === 'dependencies'}
			<FormError message={m.deps_unavailable()} />
		{/if}
	</Tabs.Content>

	<Tabs.Content value="updates" class="flex flex-col gap-section">
		{#if data.updates}
			<UpdatesTab data={data.updates} />
		{/if}
	</Tabs.Content>
</Tabs.Root>
