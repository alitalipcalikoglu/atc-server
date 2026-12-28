<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	// Network interfaces of the server and the DNS servers it asks.
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { SystemSettings } from '#lib/server/host/system-settings.js';

	let { settings }: { settings: SystemSettings } = $props();

	const dns = $derived(settings.dns);
	const current = $derived(dns.own.length > 0 ? dns.own : dns.network);
	let open = $state(false);
	let servers = $state('');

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

<SectionCard
	title={m.server_settings_network_title()}
	description={m.server_settings_network_desc()}
	layout="stack"
>
	{#snippet tools()}
		<RefreshButton scope="server" />
	{/snippet}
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
	<SettingRow
		label={m.server_settings_dns()}
		description={dns.available
			? dns.own.length > 0
				? m.server_settings_dns_own_desc()
				: m.server_settings_dns_network_desc()
			: m.server_settings_dns_unavailable()}
	>
		{#snippet control()}
			<div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
				<code class="text-sm wrap-anywhere" data-testid="server-dns">
					{current.join(', ') || m.docker_value_none()}
				</code>
				{#if dns.available}
					<Button
						variant="secondary"
						class="tap"
						onclick={() => {
							servers = dns.own.join('\n');
							open = true;
						}}
					>
						{m.server_settings_dns_change()}
					</Button>
				{/if}
			</div>
		{/snippet}
	</SettingRow>
</SectionCard>

<FormDialog
	bind:open
	title={m.server_settings_dns_title()}
	description={m.server_settings_dns_dialog_desc()}
	action={act('dns')}
	submitLabel={m.server_settings_dns_submit()}
	onsuccess={() => toast.success(m.server_settings_dns_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="server-dns-servers"
			name="servers"
			label={m.server_settings_dns()}
			help={m.server_settings_dns_help()}
			error={errors.servers}
			rows={3}
			mono
			bind:value={servers}
		/>
	{/snippet}
</FormDialog>
