<script lang="ts">
	import NumberField from '#lib/components/app/NumberField.svelte';
	import DnsProviderCard from '#lib/components/dns/DnsProviderCard.svelte';
	import AuditTab from './AuditTab.svelte';
	import ApiTab from './ApiTab.svelte';
	import UsersTab from './UsersTab.svelte';
	import { mayChange } from '#lib/may-change.js';
	import PasskeysCard from '#lib/components/account/PasskeysCard.svelte';
	import TwoFactorCards from '#lib/components/account/TwoFactorCards.svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { SETTINGS_TAB_IDS, settingsTab, type SettingsTab } from '#lib/settings-tabs.js';
	import XIcon from '@lucide/svelte/icons/x';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import ComboboxField from '#lib/components/app/ComboboxField.svelte';
	import InlineSave from '#lib/components/app/InlineSave.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import LocaleSwitch from '#lib/components/app/LocaleSwitch.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ThemeToggle from '#lib/components/app/ThemeToggle.svelte';
	import DependenciesTab from './DependenciesTab.svelte';
	import MaintenanceTab from './MaintenanceTab.svelte';
	import PanelUpdates from '#lib/components/update/PanelUpdates.svelte';
	import { CLOCKS, DATE_STYLES, formatInstant, SAMPLE_INSTANT } from '#lib/datetime.js';
	import { formatDateTime } from '#lib/format.js';
	import { SESSION_DAYS, SESSION_MAX } from '#lib/session-lifetime.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { PageSubmit } from '#lib/form-submit.svelte.js';
	import { Edited } from '#lib/edited.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';

	let { data, form }: PageProps = $props();

	const tab = $derived(settingsTab(page.url.searchParams.get('tab')));
	const tabLabels: Record<SettingsTab, () => string> = {
		general: m.settings_tab_general,
		account: m.settings_tab_account,
		security: m.settings_tab_security,
		users: m.settings_tab_users,
		api: m.settings_tab_api,
		maintenance: m.settings_tab_maintenance,
		dependencies: m.settings_tab_dependencies,
		updates: m.settings_tab_updates,
		dns: m.settings_tab_dns,
		audit: m.settings_tab_audit
	};

	const nameSend = new PageSubmit();
	const usernameSend = new PageSubmit();
	const passwordSend = new PageSubmit({ reset: true });
	const usernameForm = $derived(form?.kind === 'username' ? form : undefined);
	const passwordForm = $derived(form?.kind === 'password' ? form : undefined);
	const sessionsForm = $derived(form?.kind === 'sessions' ? form : undefined);
	const nameForm = $derived(form?.kind === 'name' ? form : undefined);
	const nameValue = $derived(nameForm?.values?.appName ?? data.appName);
	const nameError = $derived(nameForm?.fieldErrors?.appName);
	const formError = $derived(nameForm?.fieldErrors?._form);

	// date/time display: the form keeps typed values on an error, otherwise shows the saved ones
	const dateTimeSend = new PageSubmit();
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

	const sessionMax = new Edited(() => String(data.sessionMax));
	const lifetime = new Edited(() => String(data.sessionDays));
	const lifetimeOptions = SESSION_DAYS.map((days) => ({
		value: String(days),
		label:
			days === 0
				? m.sessions_lifetime_never()
				: days === 120
					? m.sessions_lifetime_months({ count: 4 })
					: m.sessions_lifetime_days({ count: days })
	}));

	type Session = PageProps['data']['sessions'][number];
	import InstallCard from '#lib/components/pwa/InstallCard.svelte';
</script>

<!-- the card is as narrow as a phone on a small laptop: only the device is a column there -->
{#snippet deviceCell(s: Session)}
	<div class="flex flex-wrap items-center gap-2">
		<span>
			{s.device ?? m.sessions_device_unknown()}
		</span>
		{#if s.id === data.currentSessionId}
			<StatusBadge tone="info" text={m.sessions_current()} />
		{/if}
	</div>
	{#if s.ip}<Muted>{s.ip}</Muted>{/if}
	<Muted>{m.sessions_last_seen({ date: formatDateTime(s.lastSeenAt) })}</Muted>
{/snippet}

<PageTitle section="{m.nav_settings()} · {tabLabels[tab]()}" />

<PageHeader title={m.nav_settings()}>
	{#snippet meta()}{m.settings_desc()}{/snippet}
	{#snippet docs()}<DocsLink doc="settings" {tab} />{/snippet}
</PageHeader>

<PageTabs tabs={SETTINGS_TAB_IDS} labels={tabLabels} value={tab}>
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
							use:enhance={nameSend.enhance}
						>
							<FormError message={formError} />
							{#if nameForm?.saved}
								<Notice tone="ok" title={m.settings_app_name_saved()} />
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
								<LoadingButton type="submit" loading={nameSend.busy}>
									{nameSend.busy ? m.action_saving() : m.action_save()}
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
					<InstallCard />
				</div>
				<SectionCard
					title={m.settings_datetime_title()}
					description={m.settings_datetime_description()}
				>
					<form
						method="POST"
						action="?tab=general&/saveDateTime"
						class="flex flex-col gap-4"
						use:enhance={dateTimeSend.enhance}
					>
						<FormError message={dtForm?.fieldErrors?._form} />
						{#if dtForm?.saved}
							<Notice tone="ok" title={m.settings_datetime_saved()} />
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
							<LoadingButton type="submit" loading={dateTimeSend.busy}>
								{dateTimeSend.busy ? m.action_saving() : m.action_save()}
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
						use:enhance={usernameSend.enhance}
					>
						{#if usernameForm?.saved}
							<Notice tone="ok" title={m.settings_username_saved()} />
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
							<LoadingButton type="submit" loading={usernameSend.busy}>
								{usernameSend.busy ? m.action_saving() : m.action_save()}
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
						use:enhance={passwordSend.enhance}
					>
						<FormError message={passwordForm?.fieldErrors?._form} />
						{#if passwordForm?.saved}
							<Notice tone="ok" title={m.settings_password_saved()} />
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
						<NewPasswordFields
							label={m.account_new_password_label()}
							help={m.account_password_help()}
							errors={passwordForm?.fieldErrors}
						/>
						<div>
							<LoadingButton type="submit" loading={passwordSend.busy}>
								{passwordSend.busy ? m.action_saving() : m.settings_password_submit()}
							</LoadingButton>
						</div>
					</form>
				</SectionCard>
			</CardGrid>
		{:else if t === 'security'}
			<CardGrid>
				<SectionCard
					title={m.settings_sessions_title()}
					description={m.settings_sessions_description({ count: data.sessionMax })}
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
						<Notice tone="ok" title={m.sessions_revoked({ count: sessionsForm.revoked })} />
					{/if}
					<!-- these two hold for every account of the panel -->
					{#if mayChange()}
						<InlineSave
							action="sessionDays"
							fields={{ days: lifetime.value }}
							changed={lifetime.changed}
							onsaved={(f: Record<string, string>) => lifetime.settle(f.days)}
							submitLabel={m.sessions_lifetime_save()}
							done={() => m.sessions_lifetime_saved()}
						>
							<SelectField
								id="session-days"
								name="days"
								label={m.sessions_lifetime()}
								help={m.sessions_lifetime_help()}
								options={lifetimeOptions}
								bind:value={lifetime.value}
							/>
						</InlineSave>
						<InlineSave
							action="sessionMax"
							fields={{ count: sessionMax.value }}
							changed={sessionMax.changed}
							onsaved={(f: Record<string, string>) => sessionMax.settle(f.count)}
							submitLabel={m.sessions_max_save()}
							done={() => m.sessions_max_saved()}
						>
							<NumberField
								id="session-max"
								name="count"
								label={m.sessions_max()}
								help={m.sessions_max_help()}
								suffix={m.sessions_max_unit()}
								min={SESSION_MAX.min}
								max={SESSION_MAX.max}
								bind:value={sessionMax.value}
							/>
						</InlineSave>
					{/if}
					<RecordTable
						label={m.settings_sessions_title()}
						items={data.sessions}
						rowKey={(s: Session) => s.id}
						columns={[
							{ label: m.sessions_col_device(), main: true, wrap: true, cell: deviceCell },
							{
								label: m.sessions_col_created(),
								hideBelow: '2xl',
								text: (s: Session) => formatDateTime(s.createdAt)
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
										device: s.device ?? m.sessions_device_unknown(),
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
				<TwoFactorCards security={data.security} />
				<PasskeysCard passkeys={data.passkeys} host={data.passkeyHost} />
			</CardGrid>
		{:else if t === 'users'}
			{#if data.users}
				<UsersTab users={data.users} />
			{/if}
		{:else if t === 'maintenance'}
			{#if data.maintenance}
				<MaintenanceTab
					values={data.maintenance.values}
					times={data.maintenance.times}
					status={data.maintenance.status}
					logs={data.maintenance.logs}
					restores={data.maintenance.restores}
					cacheBytes={data.maintenance.cacheBytes}
					form={maintenanceForm}
				/>
			{/if}
		{:else if t === 'dependencies'}
			{#if data.dependencies}
				<DependenciesTab data={data.dependencies} />
			{:else if tab === 'dependencies'}
				<FormError message={m.deps_unavailable()} />
			{/if}
		{:else if t === 'audit'}
			{#if data.audit}
				<AuditTab audit={data.audit} />
			{/if}
		{:else if t === 'dns'}
			{#if data.dns}
				<DnsProviderCard dns={data.dns.provider} />
			{/if}
		{:else if t === 'api'}
			{#if data.api}
				<ApiTab api={data.api} />
			{/if}
		{:else if t === 'updates'}
			{#if data.updates}
				<PanelUpdates data={data.updates} refreshScope="settings" />
			{/if}
		{/if}
	{/snippet}
</PageTabs>
