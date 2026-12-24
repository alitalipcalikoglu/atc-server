<script lang="ts">
	// "Access and redirects" of a site: www/bare redirect, own redirects, response headers,
	// password protection, an address allowlist and a maintenance page. Each change goes to Caddy at once.
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import VpnAccessCard from '#lib/components/vpn/VpnAccessCard.svelte';
	import SiteDnsCard from '#lib/components/dns/SiteDnsCard.svelte';
	import type { VpnAccessView } from '#lib/vpn.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { canonicalLabels } from '#lib/sites-labels.js';
	import type { Canonical, SiteRulesView } from '#lib/site-rules.js';
	import RedirectFields from '#lib/components/app/RedirectFields.svelte';
	import type { SiteView } from '#lib/sites.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		site,
		rules,
		vpn,
		apps
	}: {
		site: SiteView;
		rules: SiteRulesView;
		vpn: VpnAccessView | null;
		/** Ids of the apps a path can lead to. */
		apps: readonly string[];
	} = $props();

	const appTargets = $derived(apps.map((a) => `app:${a}`).join(', '));

	type Dialog = 'redirects' | 'headers' | 'paths' | 'auth' | 'allow' | 'message' | 'maintenance';
	let dialog = $state<Dialog | null>(null);
	const opener = (d: Dialog) => ({
		get open() {
			return dialog === d;
		},
		set open(v: boolean) {
			if (!v && dialog === d) dialog = null;
		}
	});
	const dialogs = {
		redirects: opener('redirects'),
		headers: opener('headers'),
		paths: opener('paths'),
		auth: opener('auth'),
		allow: opener('allow'),
		message: opener('message'),
		maintenance: opener('maintenance')
	};

	// the dialogs start from what is saved each time they open
	let form = $state<{
		canonical: Canonical;
		https: boolean;
		redirects: string;
		headers: string;
		paths: string;
		allow: string;
		message: string;
	}>({
		canonical: 'none',
		https: true,
		redirects: '',
		headers: '',
		paths: '',
		allow: '',
		message: ''
	});
	function edit(d: Dialog): void {
		form = {
			canonical: rules.canonical,
			https: rules.https,
			redirects: rules.redirects,
			headers: rules.headers,
			paths: rules.paths,
			allow: rules.allow,
			message: rules.maintenance.message
		};
		dialog = d;
	}

	const short = (text: string): string => {
		const line = text.split('\n')[0].trim();
		return line.length > 120 ? `${line.slice(0, 120)}…` : line;
	};
	const count = (text: string): number => text.split('\n').filter((l) => l.trim()).length;
	const example = $derived(
		site.domains.find((d) => !d.startsWith('www.') && !d.startsWith('*.')) ?? 'example.com'
	);
	const done = (text: string) => () => {
		dialog = null;
		toast.success(text);
	};
</script>

{#if rules.unreadable}
	<!-- nothing of the rules can be shown or changed: the one way on is to begin again -->
	<Notice tone="err" title={m.siterules_unreadable_title()} testid="rules-unreadable">
		<p>{m.siterules_unreadable_desc()}</p>
	</Notice>
	<SectionCard title={m.siterules_reset_card_title()} description={m.siterules_reset_card_desc()}>
		<SettingRow label={m.siterules_reset_label()} description={m.siterules_reset_row_desc()}>
			{#snippet control()}
				<ConfirmForm
					action={act('rulesReset')}
					label={m.siterules_reset()}
					title={m.siterules_reset_title()}
					description={m.siterules_reset_desc({ domains: site.domains.join(', ') })}
					confirmLabel={m.siterules_reset_submit()}
					done={() => m.siterules_reset_done()}
					failed={(error: string) => toast.error(error)}
				/>
			{/snippet}
		</SettingRow>
	</SectionCard>
{:else}
	<CardGrid cols={3}>
		<SectionCard title={m.siterules_redirects_title()} description={m.siterules_redirects_desc()}>
			<SettingRow
				label={m.siterules_redirects_label()}
				description={[
					...(site.tls === 'auto' && rules.https ? [m.redirect_https_on()] : []),
					canonicalLabels[rules.canonical](),
					m.siterules_redirects_count({ count: count(rules.redirects) })
				].join(' · ')}
			>
				{#snippet control()}
					<Button variant="secondary" class="tap" onclick={() => edit('redirects')}>
						{m.siterules_edit()}
					</Button>
				{/snippet}
			</SettingRow>
			<SettingRow
				label={m.siterules_paths_label()}
				description={m.siterules_paths_count({ count: count(rules.paths) })}
			>
				{#snippet control()}
					<Button variant="secondary" class="tap" onclick={() => edit('paths')}>
						{m.siterules_edit()}
					</Button>
				{/snippet}
			</SettingRow>
			<SettingRow
				label={m.siterules_headers_label()}
				description={m.siterules_headers_count({ count: count(rules.headers) })}
			>
				{#snippet control()}
					<Button variant="secondary" class="tap" onclick={() => edit('headers')}>
						{m.siterules_edit()}
					</Button>
				{/snippet}
			</SettingRow>
		</SectionCard>

		<SectionCard title={m.siterules_access_title()} description={m.siterules_access_desc()}>
			<SettingRow label={m.siterules_auth_label()} description={m.siterules_auth_desc()}>
				{#snippet badge()}
					<span data-testid="site-auth">
						{#if rules.authUser}
							<StatusBadge tone="ok" text={m.siterules_auth_on({ user: rules.authUser })} />
						{:else}
							<StatusBadge tone="muted" text={m.siterules_auth_off()} />
						{/if}
					</span>
				{/snippet}
				{#snippet control()}
					<div class="flex flex-wrap items-center justify-end gap-2">
						<Button variant="secondary" class="tap" onclick={() => edit('auth')}>
							{rules.authUser ? m.siterules_auth_change() : m.siterules_auth_set()}
						</Button>
						{#if rules.authUser}
							<ConfirmForm
								action={act('rulesAuthClear')}
								label={m.siterules_auth_clear()}
								title={m.siterules_auth_clear_title()}
								description={m.siterules_auth_clear_desc({ domains: site.domains.join(', ') })}
								confirmLabel={m.siterules_auth_clear_submit()}
								done={() => m.siterules_auth_cleared()}
								failed={(error: string) => toast.error(error)}
							/>
						{/if}
					</div>
				{/snippet}
			</SettingRow>
			<SettingRow
				label={m.siterules_allow_label()}
				description={rules.allow
					? m.siterules_allow_count({ count: count(rules.allow) })
					: m.siterules_allow_everyone()}
			>
				{#snippet control()}
					<Button variant="secondary" class="tap" onclick={() => edit('allow')}>
						{m.siterules_edit()}
					</Button>
				{/snippet}
			</SettingRow>
		</SectionCard>

		<SectionCard
			title={m.siterules_maintenance_title()}
			description={m.siterules_maintenance_desc()}
		>
			<div data-testid="site-maintenance">
				<SwitchRow
					label={m.siterules_maintenance_switch()}
					description={m.siterules_maintenance_switch_desc()}
					checked={rules.maintenance.on}
					onchange={() => (dialog = 'maintenance')}
				/>
			</div>
			<SettingRow
				label={m.siterules_message_label()}
				description={rules.maintenance.message
					? short(rules.maintenance.message)
					: m.siterules_message_default()}
			>
				{#snippet control()}
					<Button variant="secondary" class="tap" onclick={() => edit('message')}>
						{m.siterules_edit()}
					</Button>
				{/snippet}
			</SettingRow>
		</SectionCard>
	</CardGrid>
{/if}

<!-- who reaches the site over the VPN, beside the names that point to it -->
<CardGrid>
	{#if vpn}
		<VpnAccessCard access={vpn} />
	{/if}
	<SiteDnsCard refreshScope="site" siteId={site.id} domains={site.domains} />
</CardGrid>

<FormDialog
	bind:open={dialogs.redirects.open}
	title={m.siterules_redirects_label()}
	description={m.siterules_redirects_dialog_desc()}
	action={act('rulesRedirects')}
	submitLabel={m.action_save()}
	onsuccess={done(m.siterules_redirects_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<RedirectFields
			idPrefix="rules"
			domain={example}
			showHttps={site.tls === 'auto'}
			note={m.siterules_canonical_both_names()}
			error={errors.canonical}
			bind:canonical={form.canonical}
			bind:https={form.https}
		/>
		<TextareaField
			id="rules-redirects"
			name="redirects"
			label={m.siterules_redirects_field()}
			help={m.siterules_redirects_help()}
			error={errors.redirects}
			rows={6}
			mono
			bind:value={form.redirects}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={dialogs.paths.open}
	title={m.siterules_paths_label()}
	description={m.siterules_paths_dialog_desc()}
	action={act('rulesPaths')}
	submitLabel={m.action_save()}
	onsuccess={done(m.siterules_paths_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="rules-paths"
			name="paths"
			label={m.siterules_paths_field()}
			help={m.siterules_paths_help()}
			error={errors.paths}
			rows={6}
			mono
			bind:value={form.paths}
		/>
		{#if apps.length}
			<Muted>{m.siterules_paths_apps({ list: appTargets })}</Muted>
		{/if}
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={dialogs.headers.open}
	title={m.siterules_headers_label()}
	description={m.siterules_headers_dialog_desc()}
	action={act('rulesHeaders')}
	submitLabel={m.action_save()}
	onsuccess={done(m.siterules_headers_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="rules-headers"
			name="headers"
			label={m.siterules_headers_field()}
			help={m.siterules_headers_help()}
			error={errors.headers}
			rows={6}
			mono
			bind:value={form.headers}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={dialogs.auth.open}
	title={m.siterules_auth_label()}
	description={m.siterules_auth_dialog_desc()}
	action={act('rulesAuth')}
	submitLabel={m.siterules_auth_submit()}
	onsuccess={done(m.siterules_auth_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="rules-auth-user"
			name="user"
			label={m.siterules_auth_user()}
			value={rules.authUser ?? ''}
			autocomplete="off"
			required
			error={errors.user}
		/>
		<TextField
			id="rules-auth-password"
			name="password"
			type="password"
			label={m.siterules_auth_password()}
			help={m.siterules_auth_password_help()}
			autocomplete="new-password"
			required
			error={errors.password}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={dialogs.allow.open}
	title={m.siterules_allow_label()}
	description={m.siterules_allow_dialog_desc()}
	action={act('rulesAllow')}
	submitLabel={m.action_save()}
	onsuccess={done(m.siterules_allow_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="rules-allow"
			name="allow"
			label={m.siterules_allow_field()}
			help={m.siterules_allow_help()}
			error={errors.allow}
			rows={6}
			mono
			bind:value={form.allow}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={dialogs.message.open}
	title={m.siterules_message_label()}
	description={m.siterules_message_dialog_desc()}
	action={act('rulesMaintenanceText')}
	submitLabel={m.action_save()}
	onsuccess={done(m.siterules_message_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="rules-message"
			name="message"
			label={m.siterules_message_label()}
			help={m.siterules_message_help()}
			error={errors.message}
			rows={5}
			bind:value={form.message}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={dialogs.maintenance.open}
	title={rules.maintenance.on
		? m.siterules_maintenance_off_title()
		: m.siterules_maintenance_on_title()}
	description={rules.maintenance.on
		? m.siterules_maintenance_off_desc({ domains: site.domains.join(', ') })
		: m.siterules_maintenance_on_desc({ domains: site.domains.join(', ') })}
	action={act('rulesMaintenance')}
	fields={{ on: rules.maintenance.on ? '0' : '1' }}
	submitLabel={rules.maintenance.on
		? m.siterules_maintenance_off_submit()
		: m.siterules_maintenance_on_submit()}
	danger={!rules.maintenance.on}
	onsuccess={done(
		rules.maintenance.on ? m.siterules_maintenance_off_done() : m.siterules_maintenance_on_done()
	)}
/>
