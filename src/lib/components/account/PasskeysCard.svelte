<script lang="ts">
	// The passkeys of the signed-in account (Settings › Sign-in security).
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { act } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { makePasskey } from '#lib/passkeys.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import XIcon from '@lucide/svelte/icons/x';

	type Passkey = {
		id: string;
		name: string;
		rpId: string;
		createdAt: string;
		lastUsedAt: string | null;
	};
	let { passkeys, host }: { passkeys: Passkey[]; host: string | null } = $props();
	const actions = new RowActions();
	let busy = $state(false);
	let error = $state<string | null>(null);

	async function add() {
		busy = true;
		error = null;
		try {
			const key = await makePasskey();
			if (!key.ok) {
				error = key.error;
				return;
			}
			await actions.run('passkeyAdd', { credential: key.credential }, () => m.passkeys_added(), {
				failed: (why) => (error = why)
			});
		} finally {
			busy = false;
		}
	}
</script>

{#snippet refresh()}
	<RefreshButton scope="settings" />
{/snippet}

<SectionCard
	title={m.passkeys_title()}
	description={m.passkeys_desc()}
	data-testid="passkeys"
	tools={refresh}
>
	{#if passkeys.length > 0}
		<RecordTable
			label={m.passkeys_title()}
			items={passkeys}
			rowKey={(p: Passkey) => p.id}
			columns={[
				{ label: m.passkeys_col_name(), main: true, wrap: true, text: (p: Passkey) => p.name },
				{ label: m.passkeys_col_host(), hideBelow: '2xl', text: (p: Passkey) => p.rpId },
				{
					label: m.passkeys_col_used(),
					hideBelow: 'md',
					text: (p: Passkey) => (p.lastUsedAt ? formatDateTime(p.lastUsedAt) : m.passkeys_never())
				}
			]}
		>
			{#snippet actions(p: Passkey)}
				<ConfirmForm
					action={act('passkeyRemove')}
					fields={{ id: p.id }}
					label={m.passkeys_remove()}
					title={m.passkeys_remove_title()}
					description={m.passkeys_remove_desc({ name: p.name })}
					confirmLabel={m.passkeys_remove_confirm()}
				>
					{#snippet icon()}<XIcon />{/snippet}
				</ConfirmForm>
			{/snippet}
		</RecordTable>
	{/if}
	<FormError message={error ?? undefined} />
	{#if host}
		<div>
			<LoadingButton variant="secondary" loading={busy} onclick={add}>
				{busy ? m.passkeys_adding() : m.passkeys_add()}
			</LoadingButton>
		</div>
	{:else}
		<Notice tone="info" title={m.passkeys_no_domain()} />
	{/if}
</SectionCard>
