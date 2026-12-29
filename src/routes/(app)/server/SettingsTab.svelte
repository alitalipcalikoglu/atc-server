<script lang="ts">
	import { everyVisible } from '#lib/visible.js';
	import type { SystemUpdatesView } from '#lib/server/host/system-updates-view.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import RebootButton from '#lib/components/system/RebootButton.svelte';
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import ComboboxField from '#lib/components/app/ComboboxField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { formatBytes, formatZonedDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { SystemSettings } from '#lib/server/host/system-settings.js';
	import InlineSave from '#lib/components/app/InlineSave.svelte';
	import { Edited } from '#lib/edited.svelte.js';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import { localeOptions, swappinessOptions } from '#lib/host-settings.js';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { SETTINGS_VIEWS, settingsView, settingsViewLabels } from './service-views.js';
	import AutoUpdatesCard from './AutoUpdatesCard.svelte';
	import IdentityCard from './IdentityCard.svelte';
	import NetworkCard from './NetworkCard.svelte';
	import PatchRunsCard from './PatchRunsCard.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';

	let {
		settings,
		updatesView
	}: { settings: SystemSettings; updatesView: SystemUpdatesView | null } = $props();

	const auto = $derived(settings.autoUpdates);
	// one category at a time: the tab was seven cards of unrelated settings
	const view = $derived(settingsView(page.url.searchParams.get('view')));
	const zoneOptions = $derived(settings.timezones.map((z) => ({ value: z, label: z })));
	// the select starts from the saved zone and follows it after a save
	const timezone = new Edited(() => settings.timezone);
	const locale = new Edited(() => settings.locale.current);
	const swappiness = new Edited(() => String(settings.swappiness));
	// the clock ticks from the server's time at load, so it stays right whatever the browser's clock says
	const skew = $derived(Date.parse(settings.localTime) - Date.now());
	let now = $state(Date.now());
	$effect(() => {
		return everyVisible(() => (now = Date.now()), 1000);
	});
	const serverClock = $derived(
		formatZonedDateTime(new Date(now + skew).toISOString(), settings.timezone)
	);
	const verbs = new RowActions();
	let swapOpen = $state(false);
	let swapGb = $state('');
	let swapJobId = $state<string | null>(null);
	let powering = $state<'reboot' | 'poweroff' | null>(null);
	let poweroffOpen = $state(false);
	const swapGbNow = $derived(Math.round(settings.swap.totalBytes / 1024 ** 3));

	const removeSwap = () =>
		verbs.run('swap', { sizeGb: '0' }, (data) => {
			if (typeof data.jobId === 'string') swapJobId = data.jobId;
		});
</script>

<PageTabs
	tabs={SETTINGS_VIEWS}
	labels={settingsViewLabels}
	value={view}
	onselect={(v: string) => void goto(`?tab=settings&view=${v}`, { reset: false })}
>
	{#if view === 'general'}
		<CardGrid>
			<SectionCard
				title={m.server_settings_clock_title()}
				description={m.server_settings_clock_desc()}
				layout="stack"
			>
				<SettingRow
					label={m.server_settings_local_time()}
					description={m.server_settings_local_time_desc({ zone: settings.timezone })}
				>
					{#snippet control()}
						<span class="text-sm tabular-nums" data-testid="server-local-time">{serverClock}</span>
					{/snippet}
				</SettingRow>
				<InlineSave
					action="timezone"
					fields={{ timezone: timezone.value }}
					changed={timezone.changed}
					onsaved={(f: Record<string, string>) => timezone.settle(f.timezone)}
					submitLabel={m.server_settings_timezone_save()}
					done={() => m.server_settings_timezone_saved({ timezone: timezone.value })}
				>
					<ComboboxField
						id="server-timezone"
						name="timezone"
						label={m.server_settings_timezone()}
						help={m.server_settings_timezone_help()}
						options={zoneOptions}
						placeholder={m.server_settings_timezone_search()}
						emptyText={m.server_settings_timezone_empty()}
						bind:value={timezone.value}
					/>
				</InlineSave>
				<SwitchRow
					id="server-ntp"
					label={m.server_settings_ntp()}
					description={m.server_settings_ntp_desc()}
					checked={settings.ntp}
					live={{
						action: 'ntp',
						fields: (on) => ({ enabled: String(on) }),
						done: (on) => (on ? m.server_settings_ntp_on() : m.server_settings_ntp_off())
					}}
				>
					{#snippet badge()}
						<StatusBadge
							tone={settings.ntpSynchronized ? 'ok' : settings.ntp ? 'info' : 'warn'}
							text={settings.ntpSynchronized
								? m.server_settings_ntp_synced()
								: settings.ntp
									? m.server_settings_ntp_waiting()
									: m.server_settings_ntp_disabled()}
						/>
					{/snippet}
				</SwitchRow>
				<InlineSave
					action="locale"
					fields={{ locale: locale.value }}
					changed={locale.changed}
					onsaved={(f: Record<string, string>) => locale.settle(f.locale)}
					submitLabel={m.server_settings_locale_save()}
					done={() => m.server_settings_locale_saved({ locale: locale.value })}
				>
					<ComboboxField
						id="server-locale"
						name="locale"
						label={m.server_settings_locale()}
						help={m.server_settings_locale_help()}
						options={localeOptions(settings.locale.all)}
						placeholder={m.server_settings_locale_search()}
						emptyText={m.server_settings_locale_empty()}
						bind:value={locale.value}
					/>
				</InlineSave>
			</SectionCard>

			<IdentityCard {settings} />

			<NetworkCard {settings} />
		</CardGrid>
	{:else if view === 'updates'}
		<AutoUpdatesCard {auto} />
		{#if auto.installed}
			<PatchRunsCard runs={settings.patchRuns} pending={settings.pendingPatches} {updatesView} />
		{/if}
	{:else}
		<CardGrid>
			<SectionCard
				title={m.server_settings_memory_title()}
				description={m.server_settings_memory_desc()}
				layout="stack"
			>
				<SettingRow
					label={m.server_settings_swap()}
					description={settings.swap.file
						? m.server_settings_swap_desc({
								file: settings.swap.file,
								used: formatBytes(settings.swap.usedBytes)
							})
						: settings.swap.totalBytes > 0
							? m.server_settings_swap_partition_desc({
									used: formatBytes(settings.swap.usedBytes)
								})
							: m.server_settings_swap_none_desc()}
				>
					{#snippet control()}
						<div class="flex flex-wrap items-center justify-end gap-2">
							<span class="text-sm tabular-nums" data-testid="server-swap">
								{formatBytes(settings.swap.totalBytes)}
							</span>
							<Button
								variant="secondary"
								class="tap"
								onclick={() => {
									swapGb = String(swapGbNow || 2);
									swapOpen = true;
								}}
							>
								{m.server_settings_swap_change()}
							</Button>
							{#if settings.swap.file}
								<ConfirmButton
									label={m.server_settings_swap_remove()}
									title={m.server_settings_swap_remove_title()}
									description={m.server_settings_swap_remove_desc({
										size: formatBytes(settings.swap.totalBytes)
									})}
									confirmLabel={m.server_settings_swap_remove_confirm()}
									onconfirm={removeSwap}
								/>
							{/if}
						</div>
					{/snippet}
				</SettingRow>
				<InlineSave
					action="swappiness"
					fields={{ value: swappiness.value }}
					changed={swappiness.changed}
					onsaved={(f: Record<string, string>) => swappiness.settle(f.value)}
					submitLabel={m.server_settings_swappiness_save()}
					done={() => m.server_settings_swappiness_saved()}
				>
					<SelectField
						id="server-swappiness"
						name="value"
						label={m.server_settings_swappiness()}
						help={m.server_settings_swappiness_help()}
						options={swappinessOptions(settings.swappiness)}
						bind:value={swappiness.value}
					/>
				</InlineSave>
				{#if settings.memoryGuard !== undefined}
					<SwitchRow
						id="server-memory-guard"
						label={m.server_settings_memory_guard()}
						description={m.server_settings_memory_guard_desc()}
						checked={settings.memoryGuard}
						live={{
							action: 'memoryGuard',
							fields: (on) => ({ enabled: String(on) }),
							done: (on) =>
								on ? m.server_settings_memory_guard_on() : m.server_settings_memory_guard_off()
						}}
					/>
				{/if}
			</SectionCard>

			<SectionCard
				title={m.server_settings_power_title()}
				description={m.server_settings_power_desc()}
				layout="stack"
			>
				{#if powering}
					<Notice
						title={powering === 'reboot'
							? m.server_settings_rebooting_title()
							: m.server_settings_poweroff_title_done()}
						testid="powering"
					>
						{powering === 'reboot'
							? m.server_settings_rebooting_desc()
							: m.server_settings_poweroff_desc_done()}
					</Notice>
				{/if}
				<div class="flex flex-wrap gap-2">
					<RebootButton
						label={m.server_settings_reboot()}
						title={m.server_settings_reboot_title()}
						description={m.server_settings_reboot_desc()}
						confirmLabel={m.server_settings_reboot_confirm()}
						done={() => void (powering = 'reboot')}
					/>
					<!-- danger-outline like ConfirmButton; the confirm itself is the password dialog below -->
					<Button
						variant="outline"
						class="tap border-destructive/50 text-destructive hover:text-destructive"
						onclick={() => (poweroffOpen = true)}
					>
						{m.server_settings_poweroff()}
					</Button>
				</div>
			</SectionCard>
		</CardGrid>
	{/if}
</PageTabs>

<FormDialog
	bind:open={poweroffOpen}
	danger
	title={m.server_settings_poweroff_title()}
	description={m.server_settings_poweroff_desc()}
	action={act('poweroff')}
	submitLabel={m.server_settings_poweroff_confirm()}
	onsuccess={() => (powering = 'poweroff')}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="poweroff-password"
			name="password"
			type="password"
			autocomplete="off"
			label={m.server_settings_poweroff_password()}
			help={m.server_settings_poweroff_password_help()}
			error={errors.password}
			required
		/>
		{#if errors.force}
			<CheckboxField id="poweroff-force" name="force" value="true" label={m.server_power_force()} />
		{/if}
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={swapOpen}
	title={m.server_settings_swap_title()}
	description={m.server_settings_swap_dialog_desc()}
	action={act('swap')}
	submitLabel={m.server_settings_swap_submit()}
	onsuccess={(d: Record<string, unknown>) => {
		if (typeof d.jobId === 'string') swapJobId = d.jobId;
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<NumberField
			id="server-swap-size"
			name="sizeGb"
			label={m.server_settings_swap_size()}
			help={m.server_settings_swap_size_help()}
			suffix="GB"
			min={1}
			max={1024}
			error={errors.sizeGb}
			bind:value={swapGb}
			required
		/>
	{/snippet}
</FormDialog>
<JobDialog bind:jobId={swapJobId} title={m.jobkind_system_swap()} />
