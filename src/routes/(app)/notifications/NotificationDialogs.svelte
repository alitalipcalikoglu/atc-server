<script lang="ts">
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import {
		ALL_FIELD_NAMES,
		DEFAULT_NTFY_URL,
		DEFAULT_SMTP_PORT,
		kindsValue,
		WEBHOOK_EXAMPLE,
		type ActiveNotice
	} from '#lib/notifications.js';
	import {
		channelKindOptions,
		eventKindOptions,
		severityOptions
	} from '#lib/notification-labels.js';
	import {
		EVENT_KINDS,
		type ChannelKind,
		type EventKind,
		type Severity
	} from '#lib/shared/notify.js';
	import type { ChannelView } from '#lib/server/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';

	let { active = $bindable(null), channels }: { active: ActiveNotice; channels: ChannelView[] } =
		$props();

	type Kind = NonNullable<ActiveNotice>['kind'];
	const shown = (kind: Kind) => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = {
		channel: {
			get open() {
				return active?.kind === 'add' || active?.kind === 'edit';
			},
			set open(v: boolean) {
				if (!v && (active?.kind === 'add' || active?.kind === 'edit')) active = null;
			}
		},
		delete: shown('delete'),
		testEvent: shown('testEvent')
	};
	const act = (name: string): string => actionUrl(page.url.search, name);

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
	let testSeverity = $state<Severity>('info');
	let testText = $state('');

	const editing = $derived.by(() => {
		const a = active;
		return a?.kind === 'edit' ? (channels.find((c) => c.id === a.id) ?? null) : null;
	});

	$effect(() => {
		const a = active;
		untrack(() => {
			if (a?.kind === 'testEvent') {
				testSeverity = 'info';
				testText = '';
			}
			if (a?.kind !== 'add' && a?.kind !== 'edit') return;
			const c = a.kind === 'edit' ? channels.find((x) => x.id === a.id) : undefined;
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
			secrets = blank();
		});
	});

	const isSet = (field: string): boolean => editing?.secretsSet[field] === true;
	const toggleKind = (k: EventKind, on: boolean): void => {
		selected = on ? [...new Set([...selected, k])] : selected.filter((x) => x !== k);
	};
	const kindOptions = eventKindOptions();
</script>

{#if active?.kind === 'add' || active?.kind === 'edit'}
	<FormDialog
		bind:open={dialogs.channel.open}
		title={editing
			? m.notif_channel_edit_title({ name: editing.name })
			: m.notif_channel_add_title()}
		description={editing ? m.notif_channel_edit_desc() : m.notif_channel_add_desc()}
		action={act('channelSave')}
		fields={editing ? { id: editing.id, kind: editing.kind } : {}}
		submitLabel={m.action_save()}
		onsuccess={(d: Record<string, unknown>) =>
			toast.success(
				d.created
					? m.notif_channel_created({ name: String(d.name) })
					: m.notif_channel_updated({ name: String(d.name) })
			)}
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
				<input type="hidden" name="secure" value={String(secure)} />
				<div class="flex min-w-0 items-center justify-between gap-3">
					<Label for="ch-secure">{m.notif_field_secure()}</Label>
					<Switch id="ch-secure" bind:checked={secure} />
				</div>
				<p class="-mt-2 text-sm text-muted-foreground">{m.notif_field_secure_help()}</p>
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
						<CopyButton value={WEBHOOK_EXAMPLE} label={m.notif_webhook_contract()} />
					</div>
					<pre
						class="max-w-full overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-sm">{WEBHOOK_EXAMPLE}</pre>
					<p class="text-sm text-muted-foreground">{m.notif_webhook_verify()}</p>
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
			{:else}
				<p class="text-sm text-muted-foreground" data-testid="webpush-help">
					{m.notif_webpush_help()}
				</p>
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
				<div class="grid gap-x-4 sm:grid-cols-2">
					{#each kindOptions as o (o.value)}
						<div class="flex min-h-9 items-center gap-2">
							<Checkbox
								id="ch-kind-{o.value}"
								disabled={allKinds}
								bind:checked={
									() => allKinds || selected.includes(o.value), (v) => toggleKind(o.value, v)
								}
							/>
							<Label for="ch-kind-{o.value}">{o.label}</Label>
						</div>
					{/each}
				</div>
				{#if errors.events}
					<p class="text-sm text-destructive">{errors.events}</p>
				{/if}
			</fieldset>
			<input type="hidden" name="enabled" value={String(enabled)} />
			<div class="flex min-w-0 items-center justify-between gap-3">
				<Label for="ch-enabled">{m.notif_field_enabled()}</Label>
				<Switch id="ch-enabled" bind:checked={enabled} />
			</div>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'delete'}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.notif_delete_title({ name: active.name })}
		description={m.notif_delete_desc({ name: active.name, pending: active.pending })}
		action={act('channelDelete')}
		fields={{ id: active.id }}
		submitLabel={m.notif_delete_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toast.success(m.notif_channel_deleted({ name: String(d.name) }))}
	/>
{:else if active?.kind === 'testEvent'}
	<FormDialog
		bind:open={dialogs.testEvent.open}
		title={m.notif_test_event_title_dialog()}
		description={m.notif_test_event_desc()}
		action={act('eventTest')}
		submitLabel={m.notif_test_event_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			Number(d.queued) > 0
				? toast.success(m.notif_test_event_queued({ count: Number(d.queued) }))
				: toast.warning(m.notif_test_event_none())}
	>
		{#snippet children(errors: Record<string, string>)}
			<SelectField
				id="te-severity"
				name="severity"
				label={m.notif_field_severity()}
				options={severityOptions()}
				error={errors.severity}
				bind:value={() => testSeverity, (v) => (testSeverity = v)}
			/>
			<TextareaField
				id="te-text"
				name="text"
				label={m.notif_field_test_text()}
				help={m.notif_field_test_text_help()}
				error={errors.text}
				rows={3}
				bind:value={testText}
			/>
		{/snippet}
	</FormDialog>
{/if}
