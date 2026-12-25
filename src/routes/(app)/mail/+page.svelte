<script lang="ts">
	// Mail: the optional mail server of this server (set up, on and off, removed).
	import MailIcon from '@lucide/svelte/icons/mail';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import DockerSetup from '#lib/components/docker/DockerSetup.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDate } from '#lib/format.js';
	import { MAIL_PASSWORD_MIN, type MailCert, type MailState } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const mail = $derived(data.mail);

	type Active = { kind: 'install' } | { kind: 'power'; on: boolean } | { kind: 'remove' } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let jobId = $state<string | null>(null);
	let jobTitle = $state('');
	let removeData = $state(false);
	const follow = (title: string) => (d: Record<string, unknown>) => {
		jobTitle = title;
		jobId = typeof d.jobId === 'string' ? d.jobId : null;
	};

	const stateLabels: Record<MailState, () => string> = {
		off: m.mail_state_off,
		running: m.mail_state_running,
		starting: m.mail_state_starting,
		unhealthy: m.mail_state_unhealthy,
		stopped: m.mail_state_stopped,
		unknown: m.mail_state_unknown
	};
	const certText = (c: MailCert | null): string =>
		!c
			? m.mail_cert_none()
			: c.source === 'self'
				? m.mail_cert_self()
				: m.mail_cert_authority({ date: formatDate(c.notAfter) });
</script>

<PageTitle section={m.nav_mail()} />

<PageHeader title={m.nav_mail()}>
	{#snippet meta()}{m.mail_page_desc()}{/snippet}
	{#snippet actions()}<DocsLink doc="mail" />{/snippet}
</PageHeader>

{#if mail.server}
	{@const server = mail.server}
	<SectionCard
		title={m.mail_server_title()}
		icon={MailIcon}
		description={m.mail_server_desc()}
		layout="rows"
		data-testid="mail-server"
	>
		{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
		<SwitchRow
			label={m.mail_enabled()}
			description={m.mail_enabled_desc()}
			checked={server.enabled}
			onchange={(on: boolean) => (active = { kind: 'power', on })}
		/>
		<KeyValue
			items={[
				{ label: m.mail_state(), value: stateLabels[server.state]() },
				{ label: m.mail_hostname(), value: server.hostname, mono: true },
				{ label: m.mail_accounts(), value: String(mail.accounts) },
				{ label: m.mail_cert(), value: certText(server.cert) }
			]}
		/>
		{#if server.state === 'stopped'}
			<Notice tone="err" title={m.mail_stopped_title()} testid="mail-stopped">
				{m.mail_stopped_desc()}
				<div class="mt-2">
					<Button
						variant="secondary"
						class="tap"
						onclick={() => (active = { kind: 'power', on: true })}
					>
						{m.mail_restart()}
					</Button>
				</div>
			</Notice>
		{/if}
		{#if server.enabled && server.cert?.source === 'self'}
			<Notice tone="warn" title={m.mail_cert_self_title()} testid="mail-cert-self">
				{m.mail_cert_self_desc({ host: server.hostname })}
			</Notice>
		{/if}
		<SettingRow label={m.mail_remove_row()} description={m.mail_remove_row_desc()}>
			{#snippet control()}
				<Button
					variant="destructive"
					class="tap"
					onclick={() => {
						removeData = false;
						active = { kind: 'remove' };
					}}
				>
					{m.mail_remove()}
				</Button>
			{/snippet}
		</SettingRow>
	</SectionCard>
{:else}
	<DockerSetup installed={mail.dockerReady} ready={mail.dockerReady ?? false} />
	{#if mail.busyPorts.length}
		<Notice tone="warn" title={m.mail_busy_ports_title()} testid="mail-ports">
			{m.mail_busy_ports({ ports: mail.busyPorts.join(', ') })}
		</Notice>
	{/if}
	<SectionCard
		title={m.mail_install_title()}
		icon={MailIcon}
		description={m.mail_install_desc()}
		layout="stack"
		data-testid="mail-install"
	>
		{#if mail.accounts}<Muted>{m.mail_install_kept({ count: mail.accounts })}</Muted>{/if}
		<div>
			<Button
				class="tap"
				disabled={!mail.dockerReady || mail.busyPorts.length > 0}
				onclick={() => (active = { kind: 'install' })}
			>
				{m.mail_install()}
			</Button>
		</div>
	</SectionCard>
{/if}

<JobDialog bind:jobId title={jobTitle} />

{#if active?.kind === 'install'}
	<FormDialog
		bind:open={dialogs.install.open}
		title={m.mail_install_dialog_title()}
		description={m.mail_install_dialog_desc()}
		action={act('install')}
		submitLabel={m.mail_install_submit()}
		onsuccess={follow(m.mail_job_install())}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="mail-hostname"
				name="hostname"
				label={m.mail_hostname()}
				help={m.mail_hostname_help()}
				value={mail.suggestedHost}
				maxlength={253}
				error={errors.hostname}
				required
			/>
			{#if mail.accounts}
				<Muted>{m.mail_install_kept({ count: mail.accounts })}</Muted>
			{:else}
				<TextField
					id="mail-address"
					name="address"
					label={m.mail_address()}
					help={m.mail_address_help()}
					maxlength={254}
					error={errors.address}
					required
				/>
				<TextField
					id="mail-password"
					name="password"
					type="password"
					autocomplete="new-password"
					label={m.mail_password()}
					help={m.mail_password_help({ min: MAIL_PASSWORD_MIN })}
					error={errors.password}
					required
				/>
			{/if}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'power'}
	{@const on = active.on}
	<FormDialog
		bind:open={dialogs.power.open}
		danger={!on}
		title={on ? m.mail_on_title() : m.mail_off_title()}
		description={on ? m.mail_on_desc() : m.mail_off_desc({ count: mail.accounts })}
		action={act('switch')}
		fields={{ on: String(on) }}
		submitLabel={on ? m.mail_on_submit() : m.mail_off_submit()}
		onsuccess={follow(on ? m.mail_job_start() : m.mail_job_stop())}
	/>
{:else if active?.kind === 'remove'}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.mail_remove_title()}
		description={m.mail_remove_desc({ host: mail.server?.hostname ?? '' })}
		action={act('remove')}
		submitLabel={m.mail_remove_submit()}
		onsuccess={follow(m.mail_job_remove())}
	>
		<SwitchField
			id="mail-remove-data"
			name="removeData"
			values={['true', 'false']}
			label={m.mail_remove_data()}
			bind:checked={removeData}
		/>
		<Muted>
			{removeData ? m.mail_remove_data_on({ count: mail.accounts }) : m.mail_remove_data_off()}
		</Muted>
	</FormDialog>
{/if}
