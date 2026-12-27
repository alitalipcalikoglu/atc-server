<script lang="ts">
	// Adds or edits a notification channel: the dialog of Notifications › Channels, also opened from
	// the panel home's setup card. It posts to the notifications page's `channelSave` action.
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { routeAction } from '#lib/action-url.js';
	import {
		ALL_FIELD_NAMES,
		DEFAULT_NTFY_URL,
		DEFAULT_SMTP_PORT,
		kindsValue,
		webhookExample
	} from '#lib/notifications.js';
	import {
		channelKindOptions,
		eventKindOptions,
		severityOptions
	} from '#lib/notification-labels.js';
	import { EVENT_KINDS, type ChannelKind, type Severity } from '#lib/shared/notify.js';
	import type { ChannelView } from '#lib/server/notify/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		open = $bindable(false),
		editing = null,
		onsaved
	}: {
		open?: boolean;
		/** The channel being edited; null adds one. */
		editing?: ChannelView | null;
		/** Instead of the saved toast: the caller says what happened (and what to do next). */
		onsaved?: (data: Record<string, unknown>) => void;
	} = $props();

	// channel form state: every opening starts from the channel being edited, or from defaults
	let kind = $state<ChannelKind>('smtp');
	let name = $state('');
	let minSeverity = $state<Severity>('info');
	let enabled = $state(true);
	let allKinds = $state(true);
	let selected = $state<string[]>([]);
	const blank = (): Record<string, string> =>
		Object.fromEntries(ALL_FIELD_NAMES.map((n) => [n, '']));
	let text = $state<Record<string, string>>(blank());
	let secrets = $state<Record<string, string>>(blank());
	let secure = $state(false);
	let allowPlaintext = $state(false);
	let allowPrivate = $state(false);

	// every opening starts from the channel being edited, or from defaults
	$effect(() => {
		if (!open) return;
		untrack(() => {
			const c = editing ?? undefined;
			kind = c?.kind ?? 'smtp';
			name = c?.name ?? '';
			minSeverity = c?.minSeverity ?? 'info';
			enabled = c?.enabled ?? true;
			allKinds = c ? c.kinds === null : true;
			selected = c?.kinds ?? [...EVENT_KINDS];
			text = {
				...blank(),
				port: String(DEFAULT_SMTP_PORT),
				baseUrl: DEFAULT_NTFY_URL,
				...c?.values
			};
			secure = c?.values.secure === 'true';
			allowPlaintext = c?.values.allowPlaintext === 'true';
			allowPrivate = c?.values.allowPrivate === 'true';
			secrets = blank();
		});
	});

	const isSet = (field: string): boolean => editing?.secretsSet[field] === true;
	const kindOptions = eventKindOptions();
</script>

<FormDialog
	bind:open
	title={editing ? m.notif_channel_edit_title({ name: editing.name }) : m.notif_channel_add_title()}
	description={editing ? m.notif_channel_edit_desc() : m.notif_channel_add_desc()}
	action={routeAction('/notifications', 'channelSave')}
	fields={editing ? { id: editing.id, kind: editing.kind } : {}}
	submitLabel={m.action_save()}
	onsuccess={(d: Record<string, unknown>) => {
		if (onsaved) onsaved(d);
		else
			toast.success(
				d.created
					? m.notif_channel_created({ name: String(d.name) })
					: m.notif_channel_updated({ name: String(d.name) })
			);
	}}
>
	{#snippet children(errors: Record<string, string>)}
		{#if !editing}
			<SelectField
				id="ch-kind"
				name="kind"
				label={m.notif_field_kind()}
				options={channelKindOptions()}
				bind:value={() => kind, (v) => (kind = v)}
			/>
		{/if}
		<TextField
			id="ch-name"
			name="name"
			label={m.notif_field_name()}
			error={errors.name}
			bind:value={name}
			required
		/>
		{#if kind === 'smtp'}
			<TextField
				id="ch-host"
				name="host"
				label={m.notif_field_host()}
				error={errors.host}
				bind:value={text.host}
				required
			/>
			<NumberField
				id="ch-port"
				name="port"
				label={m.notif_field_port()}
				error={errors.port}
				min={1}
				max={65535}
				bind:value={text.port}
				required
			/>
			<SwitchRow
				id="ch-secure"
				name="secure"
				label={m.notif_field_secure()}
				description={m.notif_field_secure_help()}
				bind:checked={secure}
			/>
			<TextField
				id="ch-user"
				name="user"
				label={m.notif_field_user()}
				error={errors.user}
				bind:value={text.user}
				autocomplete="off"
			/>
			<SecretField
				id="ch-password"
				name="password"
				label={m.notif_field_password()}
				isSet={isSet('password')}
				error={errors.password}
				bind:value={secrets.password}
			/>
			<TextField
				id="ch-from"
				name="from"
				label={m.notif_field_from()}
				error={errors.from}
				bind:value={text.from}
				required
			/>
			<TextField
				id="ch-to"
				name="to"
				label={m.notif_field_to()}
				help={m.notif_field_to_help()}
				error={errors.to}
				bind:value={text.to}
				required
			/>
			<SwitchRow
				id="ch-allowPlaintext"
				name="allowPlaintext"
				label={m.notif_field_allow_plaintext()}
				description={m.notif_field_allow_plaintext_help()}
				bind:checked={allowPlaintext}
			/>
		{:else if kind === 'telegram'}
			<SecretField
				id="ch-botToken"
				name="botToken"
				label={m.notif_field_bot_token()}
				isSet={isSet('botToken')}
				error={errors.botToken}
				required
				bind:value={secrets.botToken}
			/>
			<TextField
				id="ch-chatId"
				name="chatId"
				label={m.notif_field_chat_id()}
				error={errors.chatId}
				bind:value={text.chatId}
				required
			/>
			<div
				class="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground"
				data-testid="telegram-help"
			>
				<p class="font-medium text-foreground">{m.notif_telegram_help_title()}</p>
				<ol class="mt-1 list-decimal space-y-1 pl-5">
					<li>{m.notif_telegram_help_1()}</li>
					<li>{m.notif_telegram_help_2()}</li>
					<li>{m.notif_telegram_help_3()}</li>
				</ol>
			</div>
		{:else if kind === 'webhook'}
			<TextField
				id="ch-url"
				name="url"
				label={m.notif_field_url()}
				help={m.notif_field_url_help()}
				error={errors.url}
				bind:value={text.url}
				required
			/>
			<SecretField
				id="ch-secret"
				name="secret"
				label={m.notif_field_secret()}
				isSet={isSet('secret')}
				help={m.notif_field_secret_help()}
				error={errors.secret}
				bind:value={secrets.secret}
			/>
			<div class="flex min-w-0 flex-col gap-1.5" data-testid="webhook-help">
				<div class="flex items-center justify-between gap-2">
					<span class="text-sm font-medium">{m.notif_webhook_contract()}</span>
					<CopyButton
						value={webhookExample(page.data.appName)}
						label={m.notif_webhook_contract()}
					/>
				</div>
				<pre
					class="max-w-full overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-sm">{webhookExample(
						page.data.appName
					)}</pre>
				<Muted>{m.notif_webhook_verify()}</Muted>
				<Muted>{m.notif_webhook_delivery_help()}</Muted>
			</div>
		{:else if kind === 'ntfy'}
			<TextField
				id="ch-baseUrl"
				name="baseUrl"
				label={m.notif_field_ntfy_url()}
				help={m.notif_field_url_help()}
				error={errors.baseUrl}
				bind:value={text.baseUrl}
				required
			/>
			<SecretField
				id="ch-topic"
				name="topic"
				label={m.notif_field_topic()}
				isSet={isSet('topic')}
				help={m.notif_field_topic_help()}
				error={errors.topic}
				required
				bind:value={secrets.topic}
			/>
			<SecretField
				id="ch-token"
				name="token"
				label={m.notif_field_token()}
				isSet={isSet('token')}
				help={m.notif_field_token_help()}
				error={errors.token}
				bind:value={secrets.token}
			/>
		{:else if kind === 'webpush'}
			<Muted data-testid="webpush-help">
				{m.notif_webpush_help()}
			</Muted>
		{/if}
		{#if kind === 'smtp' || kind === 'webhook' || kind === 'ntfy'}
			<SwitchRow
				id="ch-allowPrivate"
				name="allowPrivate"
				label={m.notif_field_allow_private()}
				description={kind === 'smtp'
					? m.notif_field_allow_private_help()
					: m.notif_field_allow_private_http_help()}
				bind:checked={allowPrivate}
			/>
		{/if}
		{#if kind !== 'webhook'}
			<Muted data-testid="delivery-help">{m.notif_delivery_at_least_once()}</Muted>
		{/if}
		<SelectField
			id="ch-severity"
			name="minSeverity"
			label={m.notif_field_min_severity()}
			help={m.notif_field_min_severity_help()}
			options={severityOptions()}
			bind:value={() => minSeverity, (v) => (minSeverity = v)}
		/>
		<fieldset class="flex min-w-0 flex-col gap-2" data-testid="kinds-group">
			<legend class="mb-1 text-sm font-medium">{m.notif_field_kinds()}</legend>
			<input type="hidden" name="events" value={kindsValue(allKinds, selected)} />
			<div class="flex min-h-9 items-center gap-2">
				<Checkbox id="ch-kinds-all" bind:checked={allKinds} />
				<Label for="ch-kinds-all">{m.notif_kinds_all()}</Label>
			</div>
			<CheckboxList id="ch-kind" options={kindOptions} all={allKinds} bind:selected />
			{#if errors.events}
				<p class="text-sm text-destructive">{errors.events}</p>
			{/if}
		</fieldset>
		<SwitchRow
			id="ch-enabled"
			name="enabled"
			label={m.notif_field_enabled()}
			bind:checked={enabled}
		/>
	{/snippet}
</FormDialog>
