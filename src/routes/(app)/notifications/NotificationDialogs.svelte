<script lang="ts">
	import ChannelFormDialog from '#lib/components/notify/ChannelFormDialog.svelte';
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import { type ActiveNotice } from '#lib/notifications.js';
	import { severityOptions } from '#lib/notification-labels.js';
	import type { Severity } from '#lib/shared/notify.js';
	import type { ChannelView } from '#lib/server/notify/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { dialogsOf } from '#lib/dialogs.js';

	let { active = $bindable(null), channels }: { active: ActiveNotice; channels: ChannelView[] } =
		$props();

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const editing = $derived.by(() => {
		const a = active;
		return a?.kind === 'edit' ? (channels.find((c) => c.id === a.id) ?? null) : null;
	});

	let testSeverity = $state<Severity>('info');
	let testText = $state('');
	// every opening of the test dialog starts empty
	$effect(() => {
		const kind = active?.kind;
		untrack(() => {
			if (kind === 'testEvent') {
				testSeverity = 'info';
				testText = '';
			}
		});
	});
</script>

{#if active?.kind === 'add' || active?.kind === 'edit'}
	<ChannelFormDialog bind:open={dialogs[active.kind].open} {editing} />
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
{:else if active?.kind === 'clear'}
	<FormDialog
		bind:open={dialogs.clear.open}
		danger
		title={m.notif_clear_title({ name: active.name })}
		description={m.notif_clear_desc({
			name: active.name,
			pending: active.pending,
			dead: active.dead
		})}
		action={act('channelClear')}
		fields={{ id: active.id }}
		submitLabel={m.notif_clear_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toast.success(m.notif_clear_done({ name: String(d.name), count: Number(d.count) }))}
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
				bind:value={testText}
			/>
		{/snippet}
	</FormDialog>
{/if}
