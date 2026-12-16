<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import ComboboxField from '#lib/components/app/ComboboxField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { formatBytes, formatDateTime, formatZonedDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { postAction } from '#lib/post-action.js';
	import type { SystemSettings } from '#lib/server/system-settings.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let { settings }: { settings: SystemSettings } = $props();

	const auto = $derived(settings.autoUpdates);
	const act = (name: string): string => actionUrl(page.url.search, name);
	const zoneOptions = $derived(settings.timezones.map((z) => ({ value: z, label: z })));
	// the select starts from the saved zone and follows it after a save
	let timezone = $derived(settings.timezone);
	// the clock ticks from the server's time at load, so it stays right whatever the browser's clock says
	const skew = $derived(Date.parse(settings.localTime) - Date.now());
	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(timer);
	});
	const serverClock = $derived(
		formatZonedDateTime(new Date(now + skew).toISOString(), settings.timezone)
	);
	let hostnameOpen = $state(false);
	let hostname = $state('');
	let ntpBusy = $state(false);
	let autoBusy = $state(false);
	let swapOpen = $state(false);
	let swapGb = $state('');
	let swapJobId = $state<string | null>(null);
	let powering = $state<'reboot' | 'poweroff' | null>(null);
	let poweroffOpen = $state(false);
	const swapGbNow = $derived(Math.round(settings.swap.totalBytes / 1024 ** 3));

	async function toggleAutoUpdates(enabled: boolean): Promise<void> {
		autoBusy = true;
		const res = await postAction(act('autoUpdates'), { enabled: String(enabled) });
		autoBusy = false;
		if (res.ok) toast.success(enabled ? m.server_settings_auto_on() : m.server_settings_auto_off());
		else toast.error(res.error);
	}

	async function removeSwap(): Promise<void> {
		const res = await postAction(act('swap'), { sizeGb: '0' });
		if (res.ok && typeof res.data.jobId === 'string') swapJobId = res.data.jobId;
		else if (!res.ok) toast.error(res.error);
	}

	async function power(kind: 'reboot' | 'poweroff'): Promise<void> {
		const res = await postAction(act(kind), {});
		if (res.ok) powering = kind;
		else toast.error(res.error);
	}

	async function saveTimezone(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		const zone = timezone;
		const res = await postAction(act('timezone'), { timezone: zone });
		if (res.ok) toast.success(m.server_settings_timezone_saved({ timezone: zone }));
		else toast.error(res.error);
	}

	async function toggleNtp(enabled: boolean): Promise<void> {
		ntpBusy = true;
		const res = await postAction(act('ntp'), { enabled: String(enabled) });
		ntpBusy = false;
		if (res.ok) toast.success(enabled ? m.server_settings_ntp_on() : m.server_settings_ntp_off());
		else toast.error(res.error);
	}

	type Iface = SystemSettings['network'][number];
</script>

{#snippet settingsColIfaceCell(n: Iface)}
	<div class="flex flex-wrap items-center gap-2">
		<span class="font-mono text-sm">{n.name}</span>
		<StatusBadge
			tone={n.state === 'up' ? 'ok' : 'muted'}
			text={n.state === 'up' ? m.server_settings_iface_up() : m.server_settings_iface_down()}
		/>
	</div>
	{#if n.mac}
		<div class="font-mono text-xs text-muted-foreground">{n.mac}</div>
	{/if}
{/snippet}

{#snippet settingsColAddressesCell(n: Iface)}
	{#if n.ipv4.length + n.ipv6.length === 0}
		<span class="text-muted-foreground">{m.docker_value_none()}</span>
	{:else}
		<div class="flex flex-col gap-0.5">
			{#each [...n.ipv4, ...n.ipv6] as addr (addr)}
				<span>{addr}</span>
			{/each}
		</div>
	{/if}
{/snippet}

<CardGrid>
	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.server_settings_clock_title()}</h2></Card.Title>
			<Card.Description>{m.server_settings_clock_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			<SettingRow
				label={m.server_settings_local_time()}
				description={m.server_settings_local_time_desc({ zone: settings.timezone })}
			>
				{#snippet control()}
					<span class="text-sm tabular-nums" data-testid="server-local-time">{serverClock}</span>
				{/snippet}
			</SettingRow>
			<form onsubmit={saveTimezone} class="flex flex-col gap-3 sm:flex-row sm:items-start">
				<div class="min-w-0 flex-1">
					<ComboboxField
						id="server-timezone"
						name="timezone"
						label={m.server_settings_timezone()}
						help={m.server_settings_timezone_help()}
						options={zoneOptions}
						placeholder={m.server_settings_timezone_search()}
						emptyText={m.server_settings_timezone_empty()}
						bind:value={timezone}
					/>
				</div>
				<!-- label (14 px) + gap (6 px): the button sits level with the select, above its help line -->
				<div class="sm:pt-5">
					<Button type="submit" class="tap" disabled={timezone === settings.timezone}>
						{m.server_settings_timezone_save()}
					</Button>
				</div>
			</form>
			<SettingRow label={m.server_settings_ntp()} description={m.server_settings_ntp_desc()}>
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
				{#snippet control()}
					<div class="flex items-center gap-3">
						<Switch
							id="server-ntp"
							aria-label={m.server_settings_ntp()}
							checked={settings.ntp}
							disabled={ntpBusy}
							onCheckedChange={(v: boolean) => void toggleNtp(v)}
						/>
					</div>
				{/snippet}
			</SettingRow>
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.server_settings_identity_title()}</h2></Card.Title>
			<Card.Description>{m.server_settings_identity_desc()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<SettingRow label={m.server_info_hostname()} description={m.server_settings_hostname_desc()}>
				{#snippet control()}
					<div class="flex items-center gap-3">
						<code class="text-sm" data-testid="server-hostname">{settings.hostname}</code>
						<Button
							variant="secondary"
							class="tap"
							onclick={() => {
								hostname = settings.hostname;
								hostnameOpen = true;
							}}
						>
							{m.server_settings_hostname_change()}
						</Button>
					</div>
				{/snippet}
			</SettingRow>
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.server_settings_network_title()}</h2></Card.Title>
			<Card.Description>{m.server_settings_network_desc()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<RecordTable
				label={m.server_settings_network_title()}
				testid="network-table"
				items={settings.network}
				rowKey={(n: Iface) => n.name}
				row={(n: Iface) => ({ 'data-iface': n.name })}
				columns={[
					{ label: m.server_settings_col_iface(), cell: settingsColIfaceCell },
					{
						label: m.server_settings_col_addresses(),
						mono: true,
						cell: settingsColAddressesCell
					}
				]}
			/>
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.server_settings_memory_title()}</h2></Card.Title>
			<Card.Description>{m.server_settings_memory_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			<SettingRow
				label={m.server_settings_swap()}
				description={settings.swap.file
					? m.server_settings_swap_desc({
							file: settings.swap.file,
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
		</Card.Content>
	</Card.Root>

	<Card.Root data-testid="auto-updates">
		<Card.Header>
			<Card.Title><h2>{m.server_settings_auto_title()}</h2></Card.Title>
			<Card.Description>{m.server_settings_auto_card_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="divide-y">
			<SettingRow
				label={m.server_settings_auto()}
				description={auto.installed
					? m.server_settings_auto_desc()
					: m.server_settings_auto_missing()}
			>
				{#snippet control()}
					<Switch
						id="server-auto-updates"
						aria-label={m.server_settings_auto()}
						checked={auto.enabled}
						disabled={autoBusy || !auto.installed}
						onCheckedChange={(v: boolean) => void toggleAutoUpdates(v)}
					/>
				{/snippet}
			</SettingRow>
			{#if auto.installed}
				<SettingRow
					label={m.server_settings_auto_last()}
					description={m.server_settings_auto_last_desc()}
				>
					{#snippet control()}
						<span class="text-sm tabular-nums">
							{auto.lastRunAt ? formatDateTime(auto.lastRunAt) : m.server_settings_auto_never()}
						</span>
					{/snippet}
				</SettingRow>
				<SettingRow label={m.server_settings_auto_next()}>
					{#snippet control()}
						<span class="text-sm tabular-nums" data-testid="auto-next">
							{auto.nextRunAt
								? formatDateTime(auto.nextRunAt)
								: m.server_settings_auto_not_planned()}
						</span>
					{/snippet}
				</SettingRow>
				<SettingRow
					label={m.server_settings_auto_reboot()}
					description={auto.autoReboot
						? m.server_settings_auto_reboot_self()
						: m.server_settings_auto_reboot_manual()}
				>
					{#snippet control()}
						<StatusBadge
							tone={auto.rebootRequired ? 'warn' : 'ok'}
							text={auto.rebootRequired
								? m.server_settings_auto_reboot_needed()
								: m.server_settings_auto_reboot_none()}
						/>
					{/snippet}
				</SettingRow>
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.server_settings_power_title()}</h2></Card.Title>
			<Card.Description>{m.server_settings_power_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			{#if powering}
				<Alert.Root role="status" data-testid="powering">
					<Alert.Title>
						{powering === 'reboot'
							? m.server_settings_rebooting_title()
							: m.server_settings_poweroff_title_done()}
					</Alert.Title>
					<Alert.Description>
						{powering === 'reboot'
							? m.server_settings_rebooting_desc()
							: m.server_settings_poweroff_desc_done()}
					</Alert.Description>
				</Alert.Root>
			{/if}
			<div class="flex flex-wrap gap-2">
				<ConfirmButton
					label={m.server_settings_reboot()}
					title={m.server_settings_reboot_title()}
					description={m.server_settings_reboot_desc()}
					confirmLabel={m.server_settings_reboot_confirm()}
					onconfirm={() => power('reboot')}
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
		</Card.Content>
	</Card.Root>
</CardGrid>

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

<FormDialog
	bind:open={hostnameOpen}
	title={m.server_settings_hostname_title()}
	description={m.server_settings_hostname_dialog_desc()}
	action={act('hostname')}
	submitLabel={m.server_settings_hostname_submit()}
	onsuccess={(d: Record<string, unknown>) =>
		toast.success(m.server_settings_hostname_saved({ hostname: String(d.hostname) }))}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="server-hostname-input"
			name="hostname"
			label={m.server_info_hostname()}
			help={m.server_settings_hostname_help()}
			error={errors.hostname}
			bind:value={hostname}
			required
		/>
	{/snippet}
</FormDialog>
