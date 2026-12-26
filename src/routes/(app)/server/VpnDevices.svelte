<script lang="ts">
	// The devices of the VPN, each with a file and a QR code that are shown once.
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import LaptopIcon from '@lucide/svelte/icons/laptop';
	import PowerIcon from '@lucide/svelte/icons/power';
	import PowerOffIcon from '@lucide/svelte/icons/power-off';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import VpnDeviceFile from '#lib/components/vpn/VpnDeviceFile.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved, warnOf } from '#lib/saved-toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import {
		vpnDiagnosis,
		type VpnDeviceFile as DeviceFile,
		type VpnDeviceView,
		type VpnView
	} from '#lib/vpn.js';

	let {
		vpn
	}: {
		vpn: VpnView;
	} = $props();

	type Active =
		| { kind: 'addDevice' }
		| { kind: 'file'; file: DeviceFile }
		| { kind: 'renew'; device: VpnDeviceView }
		| { kind: 'deviceOn'; device: VpnDeviceView }
		| { kind: 'removeDevice'; device: VpnDeviceView }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const diagnosis = $derived(vpnDiagnosis(vpn));
	const statusText = (d: VpnDeviceView): string =>
		!d.enabled ? m.vpn_device_off() : d.connected ? m.vpn_device_connected() : m.vpn_device_idle();
	const fileOf = (data: Record<string, unknown>): DeviceFile | null => {
		const f = data.file as DeviceFile | undefined;
		return f && typeof f.conf === 'string' ? f : null;
	};
	/** The file of a device, shown in place of the dialog that made it. */
	const showFile = (data: Record<string, unknown>): void => {
		const file = fileOf(data);
		warnOf(data);
		if (file) active = { kind: 'file', file };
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
			onclick={() => (active = { kind: 'addDevice' })}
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
				text: (d: VpnDeviceView) => m.vpn_traffic({ rx: formatBytes(d.rx), tx: formatBytes(d.tx) })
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

{#if active?.kind === 'addDevice'}
	<FormDialog
		bind:open={dialogs.addDevice.open}
		title={m.vpn_device_add_title()}
		description={m.vpn_device_add_desc()}
		action={act('vpnDeviceAdd')}
		submitLabel={m.vpn_device_add_submit()}
		onsuccess={showFile}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="vpn-device-name"
				name="name"
				label={m.vpn_device_name()}
				help={m.vpn_device_name_help()}
				maxlength={40}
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
		onsuccess={showFile}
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
{/if}
