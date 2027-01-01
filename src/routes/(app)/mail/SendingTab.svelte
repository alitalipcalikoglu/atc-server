<script lang="ts">
	// Mail › Sending: straight to the receiving servers or through a sending service, one mail to try
	// the way, and what waits to go out.
	import { enhance } from '$app/forms';
	import InboxIcon from '@lucide/svelte/icons/inbox';
	import SendIcon from '@lucide/svelte/icons/send';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import MailRefusal from '#lib/components/app/MailRefusal.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { syncForm } from '#lib/form-sync.svelte.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import {
		MAIL_RELAY_PORTS,
		type MailQueued,
		type MailQueueView,
		type MailView
	} from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { toastSaved } from '#lib/saved-toast.js';

	let {
		mail,
		server,
		queue,
		onjob
	}: {
		mail: MailView;
		server: NonNullable<MailView['server']>;
		queue: MailQueueView | null;
		onjob: (title: string, data: Record<string, unknown>) => void;
	} = $props();

	let mode = $state('direct');
	let host = $state('');
	let port = $state('');
	let user = $state('');
	syncForm(
		() => server.relay,
		(relay) => {
			mode = relay ? 'relay' : 'direct';
			host = relay?.host ?? '';
			port = String(relay?.port ?? MAIL_RELAY_PORTS[0]);
			user = relay?.user ?? '';
		}
	);
	let password = $state('');
	const save = new FormSubmit({
		onok: (d) => {
			password = '';
			toastSaved(d, m.mail_relay_saved());
		}
	});

	let picked = $state('');
	// an account added or deleted meanwhile: never an address that is not in the list
	const from = $derived(
		mail.accounts.some((a) => a.address === picked) ? picked : (mail.accounts[0]?.address ?? '')
	);
	let to = $state('');
	const test = new FormSubmit({ onok: (d) => onjob(m.mail_test_title(), d), refresh: 'never' });

	const verbs = new RowActions();
	const queued = (action: 'flush' | 'delete', id: string | null, said: string) =>
		verbs.run('queue', { action, ...(id && { id }) }, () => said, { key: id ?? action });
</script>

{#snippet mailCell(q: MailQueued)}
	<span class="break-words">{q.sender || m.mail_queue_no_sender()}</span>
	<Muted as="span">{formatDateTime(q.arrivedAt)} · {formatBytes(q.size)}</Muted>
	{#each q.recipients as r (r.address)}
		<div class="min-w-0 text-sm break-words">
			{m.mail_queue_to({ address: r.address })}
			<MailRefusal reply={r.reason} brief />
		</div>
	{/each}
{/snippet}

<SectionCard
	title={m.mail_relay_title()}
	description={m.mail_relay_desc()}
	layout="stack"
	data-testid="mail-relay"
>
	<form method="POST" action={act('relay')} class="flex flex-col gap-4" use:enhance={save.enhance}>
		<FormError
			message={save.error && !Object.keys(save.fieldErrors).length ? save.error : undefined}
		/>
		<SelectField
			id="mail-relay-mode"
			name="mode"
			label={m.mail_relay_mode()}
			help={mode === 'relay' ? m.mail_relay_mode_relay_help() : m.mail_relay_mode_direct_help()}
			options={[
				{ value: 'direct', label: m.mail_relay_direct() },
				{ value: 'relay', label: m.mail_relay_service() }
			]}
			bind:value={mode}
		/>
		{#if mode === 'relay'}
			<TextField
				id="mail-relay-host"
				name="host"
				label={m.mail_relay_host()}
				help={m.mail_relay_host_help()}
				maxlength={253}
				bind:value={host}
				error={save.fieldErrors.host}
				required
			/>
			<SelectField
				id="mail-relay-port"
				name="port"
				label={m.mail_relay_port()}
				help={m.mail_relay_port_help()}
				options={MAIL_RELAY_PORTS.map((p) => ({ value: String(p), label: String(p) }))}
				bind:value={port}
				error={save.fieldErrors.port}
			/>
			<TextField
				id="mail-relay-user"
				name="user"
				label={m.mail_relay_user()}
				autocomplete="off"
				maxlength={256}
				bind:value={user}
				error={save.fieldErrors.user}
				required
			/>
			<SecretField
				id="mail-relay-password"
				name="password"
				label={m.mail_relay_password()}
				help={m.mail_relay_password_help()}
				isSet={server.relay !== null}
				bind:value={password}
				error={save.fieldErrors.password}
			/>
			<Notice tone="info" title={m.mail_relay_domains_title()}>{m.mail_relay_domains()}</Notice>
		{/if}
		<div>
			<LoadingButton type="submit" loading={save.busy}>
				{save.busy ? m.mail_relay_saving() : m.action_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>

<SectionCard
	title={m.mail_test_title()}
	description={m.mail_test_desc()}
	layout="stack"
	data-testid="mail-test"
>
	<form method="POST" action={act('test')} class="flex flex-col gap-4" use:enhance={test.enhance}>
		<FormError
			message={test.error && !Object.keys(test.fieldErrors).length ? test.error : undefined}
		/>
		<SelectField
			id="mail-test-from"
			name="from"
			label={m.mail_test_from()}
			options={mail.accounts.map((a) => ({ value: a.address, label: a.address }))}
			bind:value={() => from, (v) => (picked = v)}
			error={test.fieldErrors.from}
		/>
		<TextField
			id="mail-test-to"
			name="to"
			label={m.mail_test_to()}
			help={m.mail_test_to_help()}
			maxlength={254}
			bind:value={to}
			error={test.fieldErrors.to}
			required
		/>
		<div>
			<LoadingButton type="submit" loading={test.busy} disabled={!server.enabled}>
				{test.busy ? m.mail_test_busy() : m.mail_test_send()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>

<SectionCard
	title={m.mail_queue_title()}
	description={m.mail_queue_desc()}
	data-testid="mail-queue"
>
	{#snippet tools()}
		<RefreshButton scope="mail" />
		<!-- also when it could not be read: too much of it may be the reason -->
		{#if queue ? queue.total > 0 : server.enabled}
			<HeaderIconButton
				icon={SendIcon}
				label={m.mail_queue_flush()}
				disabled={verbs.busy('flush')}
				onclick={() => void queued('flush', null, m.mail_queue_flushed())}
			/>
			<ConfirmButton
				iconComponent={Trash2Icon}
				label={m.mail_queue_clear()}
				title={m.mail_queue_clear_title()}
				description={queue
					? m.mail_queue_clear_desc({ count: queue.total })
					: m.mail_queue_clear_unknown()}
				confirmLabel={m.mail_delete_submit()}
				onconfirm={() => queued('delete', null, m.mail_queue_cleared())}
			/>
		{/if}
	{/snippet}
	{#if queue && queue.total > queue.messages.length}
		<Muted>{m.mail_queue_shown({ shown: queue.messages.length, total: queue.total })}</Muted>
	{/if}
	<RecordTable
		label={m.mail_queue_title()}
		testid="mail-queue-rows"
		items={queue?.messages ?? []}
		empty={{
			icon: InboxIcon,
			title: server.enabled && !queue ? m.mail_queue_unknown() : m.mail_queue_empty_title(),
			description: m.mail_queue_empty_desc()
		}}
		rowKey={(q: MailQueued) => q.id}
		row={(q: MailQueued) => ({ 'data-queued': q.id })}
		columns={[{ label: m.mail_queue_mail(), main: true, wrap: true, cell: mailCell }]}
	>
		{#snippet actions(q: MailQueued)}
			<ConfirmButton
				iconComponent={Trash2Icon}
				label={m.mail_queue_remove()}
				title={m.mail_queue_remove_title()}
				description={m.mail_queue_remove_desc({
					address: q.recipients.map((r) => r.address).join(', ')
				})}
				confirmLabel={m.mail_delete_submit()}
				onconfirm={() => queued('delete', q.id, m.mail_queue_removed())}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>
