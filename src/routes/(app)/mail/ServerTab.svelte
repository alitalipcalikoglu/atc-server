<script lang="ts">
	// Mail › Server: the state of the mail server, on and off, its removal.
	import MailIcon from '@lucide/svelte/icons/mail';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDate } from '#lib/format.js';
	import type { MailCert, MailState, MailView, WebmailView } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import BansCard from './BansCard.svelte';
	import WebmailCard from './WebmailCard.svelte';

	let {
		mail,
		server,
		webmail,
		bans,
		onjob
	}: {
		mail: MailView;
		server: NonNullable<MailView['server']>;
		webmail: WebmailView | null;
		/** Null while the mail server cannot be asked. */
		bans: string[] | null;
		/** The page shows the job: this tab is gone once the mail server is. */
		onjob: (title: string, data: Record<string, unknown>) => void;
	} = $props();

	type Active = { kind: 'power'; on: boolean } | { kind: 'remove' } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let removeData = $state(false);
	const follow = (title: string) => (d: Record<string, unknown>) => onjob(title, d);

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
			{ label: m.mail_accounts(), value: String(mail.accounts.length) },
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

{#if webmail}<WebmailCard {webmail} enabled={server.enabled} {onjob} />{/if}
{#if server.enabled}<BansCard {bans} />{/if}

{#if active?.kind === 'power'}
	{@const on = active.on}
	<FormDialog
		bind:open={dialogs.power.open}
		danger={!on}
		title={on ? m.mail_on_title() : m.mail_off_title()}
		description={on ? m.mail_on_desc() : m.mail_off_desc({ count: mail.accounts.length })}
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
		description={m.mail_remove_desc({ host: server.hostname })}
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
			{removeData
				? m.mail_remove_data_on({ count: mail.accounts.length })
				: m.mail_remove_data_off()}
		</Muted>
	</FormDialog>
{/if}
