<script lang="ts">
	// The proxies in front of the server: whose word on the visitor's address the sites, their address
	// lists and the panel believe, and what Cloudflare has to show for its word to count.
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import { formatDate } from '#lib/format.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { CloudflareMode } from '#lib/cloudflare.js';
	import type { ProxyView } from '#lib/server/trusted-proxies.js';
	import * as m from '#lib/paraglide/messages.js';

	let { proxies }: { proxies: ProxyView } = $props();

	const verbs = new RowActions();
	let choosing = $state(false);
	let mode = $state<string>('auto');
	let certifying = $state(false);
	let ca = $state('');
	let editing = $state(false);
	let ranges = $state('');

	const modes: { value: CloudflareMode; label: string }[] = $derived([
		{ value: 'auto', label: m.sites_proxy_mode_auto() },
		{ value: 'on', label: m.sites_proxy_mode_on() },
		{ value: 'off', label: m.sites_proxy_mode_off() }
	]);
	const standing = $derived(
		proxies.mode === 'on'
			? m.sites_proxy_cloudflare_always()
			: proxies.mode === 'off'
				? m.sites_proxy_cloudflare_never()
				: proxies.names.length
					? m.sites_proxy_cloudflare_auto_on({ names: proxies.names.join(', ') })
					: proxies.assumed
						? m.sites_proxy_cloudflare_auto_assumed()
						: m.sites_proxy_cloudflare_auto_off()
	);
</script>

<SectionCard title={m.sites_proxy_title()} description={m.sites_proxy_desc()}>
	{#snippet tools()}
		<!-- under "auto" the card rests on what the names resolve to: looked up now when asked -->
		<RefreshButton onrefresh={async () => void (await verbs.run('proxyLook', {}, () => {}))} />
	{/snippet}
	{#if proxies.trusted && !proxies.ca}
		<Notice tone="warn" testid="proxy-unproven" title={m.sites_proxy_unproven_title()}>
			{m.sites_proxy_unproven()}
		</Notice>
	{/if}
	<div data-testid="proxy-cloudflare">
		<SettingRow label={m.sites_proxy_cloudflare()} description={standing}>
			{#snippet badge()}
				<StatusBadge
					tone={proxies.trusted ? 'ok' : 'muted'}
					text={proxies.trusted ? m.sites_proxy_trusted() : m.sites_proxy_untrusted()}
				/>
			{/snippet}
			{#snippet control()}
				<Button
					variant="secondary"
					class="tap"
					onclick={() => {
						mode = proxies.mode;
						choosing = true;
					}}
				>
					{m.sites_proxy_change()}
				</Button>
			{/snippet}
		</SettingRow>
	</div>
	<div data-testid="proxy-client-ca">
		<SettingRow
			label={m.sites_proxy_ca()}
			description={proxies.ca
				? m.sites_proxy_ca_on({
						subject: proxies.ca.subject,
						date: formatDate(proxies.ca.notAfter.slice(0, 10))
					})
				: proxies.caUnusable
					? m.sites_proxy_ca_unusable()
					: m.sites_proxy_ca_off()}
		>
			{#snippet badge()}
				<StatusBadge
					tone={proxies.ca ? 'ok' : proxies.caUnusable ? 'err' : 'muted'}
					text={proxies.ca
						? m.sites_proxy_ca_required()
						: proxies.caUnusable
							? m.sites_proxy_ca_expired()
							: m.sites_proxy_ca_not_required()}
				/>
			{/snippet}
			{#snippet control()}
				<Button
					variant="secondary"
					class="tap"
					onclick={() => {
						ca = '';
						certifying = true;
					}}
				>
					{proxies.ca || proxies.caUnusable ? m.sites_proxy_change() : m.sites_proxy_ca_set()}
				</Button>
				{#if proxies.ca || proxies.caUnusable}
					<ConfirmButton
						label={m.sites_proxy_ca_remove()}
						title={m.sites_proxy_ca_remove_title()}
						description={m.sites_proxy_ca_remove_desc()}
						confirmLabel={m.sites_proxy_ca_remove_submit()}
						onconfirm={() => verbs.run('proxyClientCaRemove', {}, () => m.sites_proxy_ca_removed())}
					/>
				{/if}
			{/snippet}
		</SettingRow>
	</div>
	<SettingRow
		label={m.sites_proxy_ranges()}
		description={proxies.ranges.length
			? m.sites_proxy_ranges_count({ count: proxies.ranges.length })
			: m.sites_proxy_ranges_none()}
	>
		{#snippet control()}
			<Button
				variant="secondary"
				class="tap"
				onclick={() => {
					ranges = proxies.ranges.join('\n');
					editing = true;
				}}
			>
				{m.siterules_edit()}
			</Button>
		{/snippet}
	</SettingRow>
</SectionCard>

<FormDialog
	bind:open={choosing}
	title={m.sites_proxy_mode_title()}
	description={m.sites_proxy_mode_desc()}
	action={act('proxyCloudflare')}
	submitLabel={m.action_save()}
	onsuccess={() => toast.success(m.sites_proxy_mode_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<SelectField
			id="proxy-mode"
			name="mode"
			label={m.sites_proxy_mode()}
			help={m.sites_proxy_mode_help()}
			options={modes}
			error={errors.mode}
			bind:value={mode}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={certifying}
	title={m.sites_proxy_ca()}
	description={m.sites_proxy_ca_desc()}
	action={act('proxyClientCa')}
	submitLabel={m.sites_proxy_ca_submit()}
	size="md"
	onsuccess={() => toast.success(m.sites_proxy_ca_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="proxy-ca"
			name="ca"
			label={m.sites_proxy_ca_field()}
			help={m.sites_proxy_ca_help()}
			error={errors.ca}
			rows={8}
			mono
			bind:value={ca}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={editing}
	title={m.sites_proxy_ranges()}
	description={m.sites_proxy_ranges_desc()}
	action={act('proxyRanges')}
	submitLabel={m.action_save()}
	onsuccess={() => toast.success(m.sites_proxy_ranges_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="proxy-ranges"
			name="ranges"
			label={m.siterules_allow_field()}
			help={m.sites_proxy_ranges_help()}
			error={errors.ranges}
			rows={6}
			mono
			bind:value={ranges}
		/>
	{/snippet}
</FormDialog>
