<script lang="ts">
	// Server › VPN: WireGuard on the server (install, set up, on/off), its devices (each with a file
	// and a QR code shown once) and the rules that open a site, an app, the panel, SSH or a port only
	// to VPN devices.
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import LaptopIcon from '@lucide/svelte/icons/laptop';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PowerIcon from '@lucide/svelte/icons/power';
	import PowerOffIcon from '@lucide/svelte/icons/power-off';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import SlidersHorizontalIcon from '@lucide/svelte/icons/sliders-horizontal';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { toastSaved, warnOf } from '#lib/saved-toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import VpnAccessFields from '#lib/components/vpn/VpnAccessFields.svelte';
	import VpnDeviceFile from '#lib/components/vpn/VpnDeviceFile.svelte';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { VPN_DEFAULT_PORT, VPN_DEFAULT_SUBNET } from '#lib/shared/vpn-net.js';
	import {
		VPN_RULE_KINDS,
		endpointProblemText,
		parsePortTarget,
		vpnDiagnosis,
		type VpnDeviceFile as DeviceFile,
		type VpnDeviceView,
		type VpnRuleKind,
		type VpnRuleView,
		type VpnView
	} from '#lib/vpn.js';

	let { vpn }: { vpn: VpnView } = $props();

	type Active =
		| { kind: 'install' }
		| { kind: 'setup' }
		| { kind: 'settings' }
		| { kind: 'power'; on: boolean }
		| { kind: 'remove' }
		| { kind: 'addDevice' }
		| { kind: 'file'; file: DeviceFile }
		| { kind: 'renew'; device: VpnDeviceView }
		| { kind: 'deviceOn'; device: VpnDeviceView }
		| { kind: 'removeDevice'; device: VpnDeviceView }
		| { kind: 'rule'; rule: VpnRuleView | null }
		| { kind: 'removeRule'; rule: VpnRuleView }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let jobId = $state<string | null>(null);

	// form fields, filled when their dialog opens
	let port = $state('');
	let subnet = $state('');
	let endpoint = $state('');
	let dns = $state(true);
	let deviceName = $state('');
	let ruleKind = $state<VpnRuleKind>('site');
	let ruleTarget = $state('');
	let rulePort = $state('');
	let ruleProto = $state('tcp');
	let ruleAll = $state(true);
	let ruleDevices = $state<string[]>([]);
	/** Opens a dialog with its fields filled. */
	const show = (a: NonNullable<Active>): void => {
		if (a.kind === 'setup') {
			port = String(VPN_DEFAULT_PORT);
			subnet = VPN_DEFAULT_SUBNET;
			endpoint = vpn.suggestedEndpoint;
			dns = true;
		} else if (a.kind === 'settings' && vpn.settings) {
			port = String(vpn.settings.port);
			endpoint = vpn.settings.endpoint;
			dns = vpn.settings.dns;
		} else if (a.kind === 'addDevice') deviceName = '';
		else if (a.kind === 'rule') {
			const r = a.rule;
			ruleKind = r?.kind ?? 'site';
			ruleTarget = r?.kind === 'site' || r?.kind === 'app' ? r.target : '';
			const at = r?.kind === 'port' ? parsePortTarget(r.target) : null;
			rulePort = at ? String(at.port) : '';
			ruleProto = at?.proto ?? 'tcp';
			ruleAll = (r?.devices ?? null) === null;
			ruleDevices = r?.devices ?? [];
		}
		active = a;
	};

	const kindLabels: Record<VpnRuleKind, () => string> = {
		site: m.vpn_kind_site,
		app: m.vpn_kind_app,
		panel: m.vpn_kind_panel,
		ssh: m.vpn_kind_ssh,
		port: m.vpn_kind_port
	};
	const ruleTargetText = (r: VpnRuleView): string =>
		r.kind === 'panel'
			? m.vpn_target_panel()
			: r.kind === 'ssh'
				? m.vpn_target_ssh()
				: m.vpn_target_named({ kind: kindLabels[r.kind](), name: r.name });
	const diagnosis = $derived(vpnDiagnosis(vpn));
	const deviceNames = $derived(new Map(vpn.devices.map((d) => [d.id, d.name])));
	const whoText = (r: VpnRuleView): string =>
		r.devices === null
			? m.vpn_rule_every_device()
			: r.devices.map((id) => deviceNames.get(id) ?? id).join(', ') || m.vpn_rule_nobody();

	const targetOptions = $derived(
		(ruleKind === 'site' ? vpn.targets.sites : vpn.targets.apps).map((t) => ({
			value: t.id,
			label: t.name
		}))
	);

	const statusText = (d: VpnDeviceView): string =>
		!d.enabled ? m.vpn_device_off() : d.connected ? m.vpn_device_connected() : m.vpn_device_idle();
	const settingsItems = $derived(
		vpn.settings
			? [
					{
						label: m.vpn_state(),
						value: vpn.active ? m.vpn_state_running() : m.vpn_state_stopped()
					},
					{ label: m.vpn_server_address(), value: vpn.settings.address, mono: true },
					{ label: m.vpn_subnet(), value: vpn.settings.subnet, mono: true },
					{
						label: m.vpn_endpoint(),
						value: `${vpn.settings.endpoint}:${vpn.settings.port}`,
						mono: true
					},
					{
						label: m.vpn_dns(),
						value: vpn.settings.dns
							? vpn.dnsActive
								? m.vpn_dns_on()
								: m.vpn_dns_waiting()
							: m.vpn_dns_off()
					},
					{ label: m.vpn_public_key(), value: vpn.settings.publicKey, mono: true }
				]
			: []
	);
	const fileOf = (data: Record<string, unknown>): DeviceFile | null => {
		const f = data.file as DeviceFile | undefined;
		return f && typeof f.conf === 'string' ? f : null;
	};
</script>

{#snippet deviceCell(d: VpnDeviceView)}
	<span class="font-medium break-words">{d.name}</span>
	<span class="font-mono text-sm text-muted-foreground">{d.address}</span>
	<!-- on a phone the state sits under the name: as a column of its own its one-line text took
	     the whole width, and the name beside it broke letter by letter -->
	<div class="sm:hidden">{@render deviceState(d, 'vpn-device-state-phone')}</div>
{/snippet}

{#snippet deviceState(d: VpnDeviceView, testid = 'vpn-device-state')}
	<div class="flex min-w-0 flex-col items-start gap-1" data-testid={testid}>
		<StatusBadge tone={d.enabled && d.connected ? 'ok' : 'muted'} text={statusText(d)} />
		<Muted as="span">
			{d.lastHandshake
				? m.vpn_last_handshake({ time: formatDateTime(d.lastHandshake) })
				: m.vpn_never_connected()}
		</Muted>
	</div>
{/snippet}

{#snippet ruleCell(r: VpnRuleView)}
	<span class="font-medium break-words">{ruleTargetText(r)}</span>
{/snippet}

{#if vpn.agentDown}
	<Notice tone="err" title={m.vpn_agent_down_title()}>{m.vpn_agent_down()}</Notice>
{:else if !vpn.settings && !vpn.installed}
	<SectionCard
		title={m.vpn_install_title()}
		icon={ShieldCheckIcon}
		description={m.vpn_install_desc()}
		layout="stack"
		data-testid="vpn-install"
	>
		<div>
			<Button class="tap" onclick={() => (active = { kind: 'install' })}>{m.vpn_install()}</Button>
		</div>
	</SectionCard>
{:else if !vpn.settings}
	<SectionCard
		title={m.vpn_setup_title()}
		icon={ShieldCheckIcon}
		description={m.vpn_setup_desc()}
		layout="stack"
		data-testid="vpn-setup"
	>
		<div>
			<Button class="tap" onclick={() => show({ kind: 'setup' })}>{m.vpn_setup()}</Button>
		</div>
	</SectionCard>
{:else}
	<SectionCard
		title={m.vpn_title()}
		description={m.vpn_desc()}
		layout="rows"
		data-testid="vpn-server"
	>
		{#snippet tools()}
			<RefreshButton scope="server" />
			<HeaderIconButton
				label={m.vpn_settings()}
				icon={SlidersHorizontalIcon}
				testid="vpn-settings"
				onclick={() => show({ kind: 'settings' })}
			/>
		{/snippet}
		<SwitchRow
			label={m.vpn_enabled()}
			description={m.vpn_enabled_desc()}
			checked={vpn.settings.enabled}
			onchange={(on: boolean) => (active = { kind: 'power', on })}
		/>
		<KeyValue items={settingsItems} />
		{#if vpn.endpointProblem}
			<Notice tone="warn" title={m.vpn_endpoint_problem_title()}>
				{endpointProblemText[vpn.endpointProblem]()}
			</Notice>
		{/if}
		<SettingRow label={m.vpn_remove_row()} description={m.vpn_remove_row_desc()}>
			{#snippet control()}
				<Button variant="destructive" class="tap" onclick={() => (active = { kind: 'remove' })}>
					{m.vpn_remove()}
				</Button>
			{/snippet}
		</SettingRow>
	</SectionCard>

	<SectionCard title={m.vpn_devices_title()} description={m.vpn_devices_desc()}>
		{#if diagnosis && vpn.settings}
			<Notice tone="warn" title={m.vpn_diag_title()}>
				{diagnosis.kind === 'noPackets'
					? m.vpn_diag_no_packets({
							names: diagnosis.names.join(', '),
							port: vpn.settings.port,
							endpoint: vpn.settings.endpoint
						})
					: m.vpn_diag_no_handshake({ names: diagnosis.names.join(', ') })}
			</Notice>
		{/if}
		{#snippet tools()}
			<RefreshButton scope="server" />
			<AddButton
				label={m.vpn_device_add()}
				testid="vpn-device-add"
				onclick={() => show({ kind: 'addDevice' })}
			/>
		{/snippet}
		<RecordTable
			label={m.vpn_devices_title()}
			testid="vpn-devices"
			items={vpn.devices}
			empty={{
				icon: LaptopIcon,
				title: m.vpn_devices_empty_title(),
				description: m.vpn_devices_empty_desc()
			}}
			rowKey={(d: VpnDeviceView) => d.id}
			row={(d: VpnDeviceView) => ({ 'data-testid': 'vpn-device-row', 'data-name': d.name })}
			columns={[
				{ label: m.vpn_col_device(), main: true, wrap: true, cell: deviceCell },
				{ label: m.vpn_col_state(), hideBelow: 'sm', cell: deviceState },
				{
					label: m.vpn_col_traffic(),
					hideBelow: 'md',
					text: (d: VpnDeviceView) =>
						m.vpn_traffic({ rx: formatBytes(d.rx), tx: formatBytes(d.tx) })
				}
			]}
		>
			{#snippet actions(d: VpnDeviceView)}
				<RowMenu label={m.vpn_device_menu({ name: d.name })}>
					<RowMenuItem
						icon={d.enabled ? PowerOffIcon : PowerIcon}
						label={d.enabled ? m.vpn_device_disable() : m.vpn_device_enable()}
						onselect={() => (active = { kind: 'deviceOn', device: d })}
					/>
					<RowMenuItem
						icon={KeyRoundIcon}
						label={m.vpn_device_renew()}
						onselect={() => (active = { kind: 'renew', device: d })}
					/>
					<RowMenuItem
						icon={Trash2Icon}
						label={m.vpn_device_remove()}
						danger
						onselect={() => (active = { kind: 'removeDevice', device: d })}
					/>
				</RowMenu>
			{/snippet}
		</RecordTable>
	</SectionCard>

	<SectionCard title={m.vpn_rules_title()} description={m.vpn_rules_desc()}>
		{#snippet tools()}
			<RefreshButton scope="server" />
			<AddButton
				label={m.vpn_rule_add()}
				testid="vpn-rule-add"
				disabled={!vpn.firewallActive}
				onclick={() => show({ kind: 'rule', rule: null })}
			/>
		{/snippet}
		{#if !vpn.firewallActive}
			<Notice tone="warn" title={m.vpn_firewall_off_title()}>{m.vpn_firewall_off()}</Notice>
		{/if}
		{#if vpn.guards.unguarded.length}
			<Notice tone="warn" title={m.vpn_unguarded_title()} testid="vpn-unguarded">
				{m.vpn_unguarded({ ports: vpn.guards.unguarded.join(', ') })}
			</Notice>
		{/if}
		{#if vpn.guards.shut.length}
			<Notice tone="warn" title={m.vpn_shut_title()} testid="vpn-shut">
				{m.vpn_shut({ ports: vpn.guards.shut.join(', ') })}
			</Notice>
		{/if}
		{#if !vpn.guards.known}
			<Notice tone="warn" title={m.vpn_guards_unread_title()} testid="vpn-guards-unread">
				{m.vpn_guards_unread()}
			</Notice>
		{/if}
		<RecordTable
			label={m.vpn_rules_title()}
			testid="vpn-rules"
			items={vpn.rules}
			empty={{
				icon: ShieldCheckIcon,
				title: m.vpn_rules_empty_title(),
				description: m.vpn_rules_empty_desc()
			}}
			rowKey={(r: VpnRuleView) => r.id}
			row={(r: VpnRuleView) => ({ 'data-testid': 'vpn-rule-row', 'data-kind': r.kind })}
			columns={[
				{ label: m.vpn_col_target(), main: true, wrap: true, cell: ruleCell },
				{ label: m.vpn_col_who(), text: whoText }
			]}
		>
			{#snippet actions(r: VpnRuleView)}
				<RowMenu label={m.vpn_rule_menu({ name: ruleTargetText(r) })}>
					<RowMenuItem
						icon={PencilIcon}
						label={m.action_edit()}
						onselect={() => show({ kind: 'rule', rule: r })}
					/>
					<RowMenuItem
						icon={Trash2Icon}
						label={m.vpn_rule_remove()}
						danger
						onselect={() => (active = { kind: 'removeRule', rule: r })}
					/>
				</RowMenu>
			{/snippet}
		</RecordTable>
	</SectionCard>
{/if}

<JobDialog bind:jobId title={m.vpn_install_job()} />

{#if active?.kind === 'install'}
	<FormDialog
		bind:open={dialogs.install.open}
		title={m.vpn_install_confirm_title()}
		description={m.vpn_install_confirm_desc()}
		action={act('vpnInstall')}
		submitLabel={m.vpn_install_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			(jobId = typeof data.jobId === 'string' ? data.jobId : null)}
	/>
{:else if active?.kind === 'setup' || active?.kind === 'settings'}
	{@const setup = active.kind === 'setup'}
	<FormDialog
		bind:open={() => true, (o) => !o && (active = null)}
		title={setup ? m.vpn_setup_dialog_title() : m.vpn_settings_title()}
		description={setup ? m.vpn_setup_dialog_desc() : m.vpn_settings_desc()}
		action={act(setup ? 'vpnSetup' : 'vpnSettings')}
		submitLabel={setup ? m.vpn_setup_submit() : m.action_save()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(data, setup ? m.vpn_setup_done() : m.vpn_settings_saved())}
	>
		{#snippet children(errors: Record<string, string>)}
			<NumberField
				id="vpn-port"
				name="port"
				label={m.vpn_port()}
				help={m.vpn_port_help()}
				min={1}
				max={65535}
				bind:value={port}
				error={errors.port}
				required
			/>
			{#if setup}
				<TextField
					id="vpn-subnet"
					name="subnet"
					label={m.vpn_subnet()}
					help={m.vpn_subnet_help()}
					bind:value={subnet}
					error={errors.subnet}
					required
				/>
			{/if}
			<TextField
				id="vpn-endpoint"
				name="endpoint"
				label={m.vpn_endpoint()}
				help={m.vpn_endpoint_help()}
				bind:value={endpoint}
				error={errors.endpoint}
				required
			/>
			<input type="hidden" name="dns" value={String(dns)} />
			<SwitchField id="vpn-dns" label={m.vpn_dns_switch()} bind:checked={dns} />
			<Muted>{m.vpn_dns_help()}</Muted>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'power'}
	{@const on = active.on}
	<FormDialog
		bind:open={dialogs.power.open}
		danger={!on}
		title={on ? m.vpn_on_title() : m.vpn_off_title()}
		description={on ? m.vpn_on_desc() : m.vpn_off_desc({ count: vpn.devices.length })}
		action={act('vpnEnabled')}
		fields={{ enabled: String(on) }}
		submitLabel={on ? m.vpn_on_submit() : m.vpn_off_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(data, on ? m.vpn_turned_on() : m.vpn_turned_off())}
	/>
{:else if active?.kind === 'remove'}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.vpn_remove_title()}
		description={m.vpn_remove_desc({ devices: vpn.devices.length, rules: vpn.rules.length })}
		action={act('vpnRemove')}
		submitLabel={m.vpn_remove_submit()}
		onsuccess={(data: Record<string, unknown>) => toastSaved(data, m.vpn_removed())}
	/>
{:else if active?.kind === 'addDevice'}
	<FormDialog
		bind:open={dialogs.addDevice.open}
		title={m.vpn_device_add_title()}
		description={m.vpn_device_add_desc()}
		action={act('vpnDeviceAdd')}
		submitLabel={m.vpn_device_add_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			const file = fileOf(data);
			warnOf(data);
			if (file) active = { kind: 'file', file };
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="vpn-device-name"
				name="name"
				label={m.vpn_device_name()}
				help={m.vpn_device_name_help()}
				maxlength={40}
				bind:value={deviceName}
				error={errors.name}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'file'}
	<Dialog.Root bind:open={dialogs.file.open}>
		<Dialog.Content>
			<Dialog.Header>
				<Dialog.Title>{m.vpn_file_title({ name: active.file.name })}</Dialog.Title>
				<Dialog.Description>{m.vpn_file_desc()}</Dialog.Description>
			</Dialog.Header>
			<VpnDeviceFile file={active.file} />
			<Dialog.Footer>
				<Button variant="secondary" class="tap" onclick={() => (active = null)}>
					{m.vpn_file_close()}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{:else if active?.kind === 'renew'}
	{@const d = active.device}
	<FormDialog
		bind:open={dialogs.renew.open}
		title={m.vpn_device_renew_title({ name: d.name })}
		description={m.vpn_device_renew_desc({ name: d.name })}
		action={act('vpnDeviceRenew')}
		fields={{ id: d.id }}
		submitLabel={m.vpn_device_renew_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			const file = fileOf(data);
			warnOf(data);
			if (file) active = { kind: 'file', file };
		}}
	/>
{:else if active?.kind === 'deviceOn'}
	{@const d = active.device}
	<FormDialog
		bind:open={dialogs.deviceOn.open}
		danger={d.enabled}
		title={d.enabled
			? m.vpn_device_disable_title({ name: d.name })
			: m.vpn_device_enable_title({ name: d.name })}
		description={d.enabled
			? m.vpn_device_disable_desc({ name: d.name })
			: m.vpn_device_enable_desc({ name: d.name })}
		action={act('vpnDeviceEnabled')}
		fields={{ id: d.id, enabled: String(!d.enabled) }}
		submitLabel={d.enabled ? m.vpn_device_disable_submit() : m.vpn_device_enable_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(
				data,
				d.enabled ? m.vpn_device_disabled({ name: d.name }) : m.vpn_device_enabled({ name: d.name })
			)}
	/>
{:else if active?.kind === 'removeDevice'}
	{@const d = active.device}
	<FormDialog
		bind:open={dialogs.removeDevice.open}
		danger
		title={m.vpn_device_remove_title({ name: d.name })}
		description={m.vpn_device_remove_desc({ name: d.name })}
		action={act('vpnDeviceRemove')}
		fields={{ id: d.id }}
		submitLabel={m.vpn_device_remove_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(data, m.vpn_device_removed({ name: d.name }))}
	/>
{:else if active?.kind === 'rule'}
	{@const editing = active.rule}
	<FormDialog
		bind:open={dialogs.rule.open}
		title={editing
			? m.vpn_rule_edit_title({ name: ruleTargetText(editing) })
			: m.vpn_rule_add_title()}
		description={m.vpn_rule_dialog_desc()}
		action={act('vpnRuleSave')}
		fields={editing ? { kind: editing.kind, target: editing.target } : {}}
		submitLabel={m.action_save()}
		onsuccess={(data: Record<string, unknown>) => toastSaved(data, m.vpn_rule_saved())}
	>
		{#snippet children(errors: Record<string, string>)}
			{#if !editing}
				<SelectField
					id="vpn-rule-kind"
					name="kind"
					label={m.vpn_rule_kind()}
					options={VPN_RULE_KINDS.map((k) => ({ value: k, label: kindLabels[k]() }))}
					bind:value={() => ruleKind, (v) => ((ruleKind = v), (ruleTarget = ''))}
				/>
				{#if ruleKind === 'site' || ruleKind === 'app'}
					<SelectField
						id="vpn-rule-target"
						name="target"
						label={ruleKind === 'site' ? m.vpn_kind_site() : m.vpn_kind_app()}
						options={targetOptions}
						bind:value={ruleTarget}
						error={errors.target}
					/>
				{:else if ruleKind === 'port'}
					<NumberField
						id="vpn-rule-port"
						name="port"
						label={m.vpn_kind_port()}
						min={1}
						max={65535}
						bind:value={rulePort}
						error={errors.target}
						required
					/>
					<SelectField
						id="vpn-rule-proto"
						name="proto"
						label={m.vpn_rule_proto()}
						options={[
							{ value: 'tcp', label: 'TCP' },
							{ value: 'udp', label: 'UDP' }
						]}
						bind:value={ruleProto}
					/>
				{:else}
					<Muted>{ruleKind === 'panel' ? m.vpn_rule_panel_help() : m.vpn_rule_ssh_help()}</Muted>
				{/if}
			{/if}
			<VpnAccessFields
				devices={vpn.devices}
				bind:all={ruleAll}
				bind:selected={ruleDevices}
				error={errors.devices}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'removeRule'}
	{@const r = active.rule}
	<FormDialog
		bind:open={dialogs.removeRule.open}
		danger
		title={m.vpn_rule_remove_title()}
		description={m.vpn_rule_remove_desc({ name: ruleTargetText(r) })}
		action={act('vpnRuleRemove')}
		fields={{ kind: r.kind, target: r.target }}
		submitLabel={m.vpn_rule_remove_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toastSaved(data, m.vpn_rule_removed({ name: ruleTargetText(r) }))}
	/>
{/if}
