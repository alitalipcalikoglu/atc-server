<script lang="ts">
	// The outside watcher the panel reports to every minute: its address is stored once the first
	// call works, shown only as set or not.
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { formatDateTime } from '#lib/format.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { HeartbeatState } from '#lib/server/notify/heartbeat.js';
	import * as m from '#lib/paraglide/messages.js';

	let { state: beat }: { state: HeartbeatState } = $props();

	let url = $state('');
	const send = new FormSubmit({
		onok: () => {
			url = '';
			toast.success(m.heartbeat_saved());
		}
	});
	const verbs = new RowActions();
	const remove = async (): Promise<void> => {
		await verbs.run('heartbeatRemove', {}, () => m.heartbeat_removed());
	};
</script>

<SectionCard title={m.heartbeat_title()} description={m.heartbeat_desc()} data-testid="heartbeat">
	{#snippet tools()}
		<RefreshButton scope="notifications" />
	{/snippet}
	<form
		method="POST"
		action={act('heartbeatSave')}
		class="flex flex-col gap-4"
		novalidate
		use:enhance={send.enhance}
	>
		<FormError message={send.error ?? undefined} />
		{#if beat.set}
			<div data-testid="heartbeat-state">
				{#if beat.lastError}
					<StatusBadge tone="err" text={m.heartbeat_failing({ error: beat.lastError })} />
				{:else if beat.lastOkAt}
					<StatusBadge tone="ok" text={m.heartbeat_ok({ time: formatDateTime(beat.lastOkAt) })} />
				{:else}
					<StatusBadge tone="muted" text={m.heartbeat_waiting()} />
				{/if}
			</div>
		{/if}
		<SecretField
			id="heartbeat-url"
			name="url"
			label={m.heartbeat_url()}
			help={m.heartbeat_url_help()}
			isSet={beat.set}
			error={send.fieldErrors.url}
			bind:value={url}
			required
		/>
		<div class="flex flex-wrap justify-end gap-2">
			{#if beat.set}
				<ConfirmButton
					label={m.heartbeat_remove()}
					title={m.heartbeat_remove_title()}
					description={m.heartbeat_remove_desc()}
					confirmLabel={m.heartbeat_remove()}
					onconfirm={remove}
				/>
			{/if}
			<LoadingButton type="submit" loading={send.busy} disabled={url === ''} class="tap">
				{m.heartbeat_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>
