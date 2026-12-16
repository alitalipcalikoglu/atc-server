<script lang="ts">
	// Who this server is: name, the owner's note, the address the internet sees, the operating
	// system with the end of its security updates, and the hardware or host it runs on.
	import { toast } from 'svelte-sonner';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { formatDate, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { supportTone } from '#lib/patches.js';
	import { postAction } from '#lib/post-action.js';
	import type { SystemSettings } from '#lib/server/system-settings.js';

	let { settings, act }: { settings: SystemSettings; act: (name: string) => string } = $props();

	const id = $derived(settings.identity);
	const tone = $derived(id.supportEnd ? supportTone(id.supportEnd) : null);
	const machine = $derived([id.vendor, id.product].filter(Boolean).join(' · '));

	let hostnameOpen = $state(false);
	let hostname = $state('');
	let noteOpen = $state(false);
	let note = $state('');
	let asking = $state(false);

	async function askPublicIp(): Promise<void> {
		asking = true;
		const res = await postAction(act('publicIp'), {});
		asking = false;
		if (res.ok) toast.success(m.identity_ip_found({ ip: String(res.data.ip) }));
		else toast.error(m.identity_ip_failed({ error: res.error }));
	}
</script>

<Card.Root data-testid="identity">
	<Card.Header>
		<Card.Title><h2>{m.server_settings_identity_title()}</h2></Card.Title>
		<Card.Description>{m.server_settings_identity_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="divide-y">
		<SettingRow label={m.server_info_hostname()} description={m.server_settings_hostname_desc()}>
			{#snippet control()}
				<code class="text-sm break-all" data-testid="server-hostname">{settings.hostname}</code>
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
			{/snippet}
		</SettingRow>
		<SettingRow label={m.identity_note()} description={settings.note || m.identity_note_empty()}>
			{#snippet control()}
				<Button
					variant="secondary"
					class="tap"
					onclick={() => {
						note = settings.note;
						noteOpen = true;
					}}
				>
					{settings.note ? m.identity_note_edit() : m.identity_note_add()}
				</Button>
			{/snippet}
		</SettingRow>
		<SettingRow
			label={m.identity_ip()}
			description={settings.publicIp?.source === 'interface'
				? m.identity_ip_interface()
				: settings.publicIp?.checkedAt
					? m.identity_ip_checked({ time: formatDateTime(settings.publicIp.checkedAt) })
					: m.identity_ip_ask_desc()}
		>
			{#snippet control()}
				{#if settings.publicIp}
					<code class="text-sm break-all" data-testid="public-ip">{settings.publicIp.ip}</code>
					<CopyButton value={settings.publicIp.ip} label={m.identity_ip()} />
				{/if}
				{#if settings.publicIp?.source !== 'interface'}
					{#if settings.publicIp}
						<HeaderIconButton
							label={m.identity_ip_again()}
							icon={RefreshCwIcon}
							loading={asking}
							onclick={() => void askPublicIp()}
						/>
					{:else}
						<LoadingButton
							variant="secondary"
							class="tap"
							loading={asking}
							onclick={() => void askPublicIp()}
						>
							{m.identity_ip_ask()}
						</LoadingButton>
					{/if}
				{/if}
			{/snippet}
		</SettingRow>
		<SettingRow
			label={m.server_info_os()}
			description={id.supportEnd
				? tone === 'err'
					? m.identity_support_over({ date: formatDate(id.supportEnd) })
					: id.extendedSupportEnd
						? m.identity_support_extended({
								date: formatDate(id.supportEnd),
								extended: formatDate(id.extendedSupportEnd)
							})
						: m.identity_support({ date: formatDate(id.supportEnd) })
				: undefined}
		>
			{#snippet badge()}
				{#if tone === 'warn'}
					<StatusBadge {tone} text={m.identity_support_soon()} />
				{:else if tone === 'err'}
					<StatusBadge {tone} text={m.identity_support_ended()} />
				{/if}
			{/snippet}
			{#snippet control()}
				<span class="text-sm" data-testid="server-os">{id.os}</span>
			{/snippet}
		</SettingRow>
		<SettingRow label={m.identity_machine()} description={machine || undefined}>
			{#snippet control()}
				<span class="text-sm" data-testid="server-machine">
					{id.virtualization
						? m.identity_virtual({ kind: id.virtualization })
						: m.identity_physical()}
				</span>
			{/snippet}
		</SettingRow>
	</Card.Content>
</Card.Root>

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

<FormDialog
	bind:open={noteOpen}
	title={m.identity_note()}
	description={m.identity_note_dialog_desc()}
	action={act('note')}
	submitLabel={m.identity_note_save()}
	onsuccess={() => toast.success(m.identity_note_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="server-note"
			name="note"
			label={m.identity_note_label()}
			help={m.identity_note_help()}
			error={errors.note}
			bind:value={note}
		/>
	{/snippet}
</FormDialog>
