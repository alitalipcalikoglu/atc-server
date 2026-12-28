<script lang="ts">
	// The keys an account may sign in with.
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { UserView } from '#lib/security.js';

	let {
		open = $bindable(false),
		user,
		onadd,
		onremove
	}: {
		open?: boolean;
		/** Whose keys; null while the dialog is shut. */
		user: UserView | null;
		onadd: (user: UserView) => void;
		onremove: (user: UserView, key: Key) => void;
	} = $props();

	type Key = UserView['keyList'][number];
</script>

<Dialog.Root bind:open>
	<Dialog.Content data-testid="keys-dialog">
		{#if user}
			{@const u = user}
			<Dialog.Header>
				<Dialog.Title>{m.security_keys_title({ name: u.name })}</Dialog.Title>
				<Dialog.Description>{m.security_keys_desc()}</Dialog.Description>
			</Dialog.Header>
			{#if u.keyList.length === 0}
				<Muted data-testid="keys-empty">
					{m.security_keys_empty()}
				</Muted>
			{:else}
				{#snippet keyCell(k: Key)}
					<div class="flex flex-wrap items-center gap-2">
						<StatusBadge tone="muted" text={m.security_key_type({ type: k.type, bits: k.bits })} />
						<span class="text-sm wrap-anywhere">{k.comment}</span>
					</div>
					<code class="text-sm wrap-anywhere">{k.fingerprint}</code>
				{/snippet}
				<RecordTable
					label={m.security_keys_list({ name: u.name })}
					items={u.keyList}
					rowKey={(k: Key) => k.fingerprint}
					row={() => ({ 'data-testid': 'key-row' })}
					columns={[{ label: m.security_col_key(), main: true, wrap: true, cell: keyCell }]}
				>
					{#snippet actions(k: Key)}
						<!-- the caller opens the confirm; dup-check: allow danger-direct -->
						<DangerIconButton
							label={m.security_key_remove_label({ fingerprint: k.fingerprint })}
							onclick={() => onremove(u, k)}
						/>
					{/snippet}
				</RecordTable>
			{/if}
			<Dialog.Footer>
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
					{/snippet}
				</Dialog.Close>
				<Button class="tap" onclick={() => onadd(u)}>
					{m.security_key_add()}
				</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
