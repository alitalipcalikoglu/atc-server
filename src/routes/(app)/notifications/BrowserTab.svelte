<script lang="ts">
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { invalidateAll } from '$app/navigation';
	import { onMount } from 'svelte';
	import { toast } from '#lib/toast.js';
	import BellOffIcon from '@lucide/svelte/icons/bell-off';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import { shortUserAgent } from '#lib/notifications.js';
	import {
		dropPush,
		pushErrorText,
		pushSubscription,
		pushSupported,
		repairPush,
		savePush
	} from '#lib/push-client.js';
	import { formatDateTime } from '#lib/format.js';
	import type { PushView } from '#lib/server/notify/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let { push }: { push: PushView } = $props();

	type PushState = 'checking' | 'unsupported' | 'denied' | 'off' | 'on';
	let pushState = $state<PushState>('checking');
	let busy = $state(false);
	type Subscription = PushView['subscriptions'][number];

	async function currentSubscription(): Promise<PushSubscription | null> {
		const reg = await navigator.serviceWorker.ready;
		return reg.pushManager.getSubscription();
	}

	async function refresh(): Promise<void> {
		if (!pushSupported()) {
			pushState = 'unsupported';
			return;
		}
		if (Notification.permission === 'denied') {
			pushState = 'denied';
			return;
		}
		try {
			await repairPush();
			const sub = await currentSubscription();
			if (!sub) {
				pushState = 'off';
				return;
			}
			const body = await getJson<Replies['push']>('/api/push');
			pushState = body.endpoints.includes(sub.endpoint) ? 'on' : 'off';
		} catch {
			pushState = 'off';
		}
	}
	onMount(() => void refresh());

	async function subscribe(): Promise<void> {
		const permission = await Notification.requestPermission();
		if (permission !== 'granted') {
			pushState = permission === 'denied' ? 'denied' : 'off';
			return;
		}
		if (push.publicKey === null) throw new Error(m.notif_push_keys_lost());
		const sub = await pushSubscription(push.publicKey, true);
		if (!sub || !(await savePush(sub))) throw new Error(m.notif_push_error());
		toast.success(m.notif_push_on_done());
	}
	async function unsubscribe(): Promise<void> {
		const sub = await currentSubscription();
		if (sub) {
			await dropPush(sub.endpoint);
			await sub.unsubscribe();
		}
		toast.success(m.notif_push_off_done());
	}
	async function toggle(on: boolean): Promise<void> {
		busy = true;
		try {
			if (on) await subscribe();
			else await unsubscribe();
		} catch (e) {
			// what the browser throws (DOMException, TypeError) is in its own language: only the
			// panel's own reasons are shown as they are
			toast.error(pushErrorText(e, m.notif_push_error()));
		}
		await refresh();
		await invalidateAll();
		busy = false;
	}

	const verbs = new RowActions();
	async function removeRow(id: string, host: string): Promise<void> {
		await verbs.run('pushRemove', { id }, () => m.notif_push_removed({ host }), { key: id });
		await refresh();
	}

	async function newKeys(): Promise<void> {
		await verbs.run('pushKeys', {}, () => m.notif_push_keys_made());
		await refresh();
	}

	const stateText = $derived(
		{
			checking: m.notif_push_state_checking(),
			unsupported: m.notif_push_state_unsupported(),
			denied: m.notif_push_state_denied(),
			off: m.notif_push_state_off(),
			on: m.notif_push_state_on()
		}[pushState]
	);
</script>

{#if push.publicKey === null}
	<Notice tone="err" title={m.notif_push_keys_lost()} testid="push-keys-lost">
		<p>{m.notif_push_keys_lost_desc()}</p>
		<ConfirmButton
			label={m.notif_push_keys_new()}
			title={m.notif_push_keys_new_title()}
			description={m.notif_push_keys_new_desc({ count: push.subscriptions.length })}
			confirmLabel={m.notif_push_keys_new_submit()}
			onconfirm={newKeys}
		/>
	</Notice>
{/if}

<SectionCard title={m.notif_push_title()} description={m.notif_push_desc()} layout="rows">
	<div data-testid="push-state" data-state={pushState}>
		<SwitchRow
			label={m.notif_push_switch()}
			description={stateText}
			checked={pushState === 'on'}
			disabled={busy ||
				push.publicKey === null ||
				pushState === 'checking' ||
				pushState === 'unsupported' ||
				pushState === 'denied'}
			onchange={(on: boolean) => void toggle(on)}
		/>
	</div>
	{#if push.publicKey !== null}
		{@const key = push.publicKey}
		<SettingRow label={m.notif_push_key()} description={m.notif_push_key_desc()}>
			{#snippet control()}
				<code class="min-w-0 truncate text-sm" data-testid="vapid-key">{key.slice(0, 24)}…</code>
				<CopyButton value={key} label={m.notif_push_key()} />
			{/snippet}
		</SettingRow>
	{/if}
</SectionCard>

<!-- the browser and the date are columns on a wide screen and lines under the name on a phone -->
{#snippet hostCell(s: Subscription)}
	<span class="font-mono text-sm wrap-anywhere">{s.host}</span>
	<span class="sm:hidden"><Muted as="span">{shortUserAgent(s.userAgent)}</Muted></span>
	<span class="md:hidden"><Muted as="span">{formatDateTime(s.createdAt)}</Muted></span>
{/snippet}

<SectionCard
	title={m.notif_subs_title()}
	description={m.notif_subs_desc({ count: push.subscriptions.length })}
>
	{#snippet tools()}
		<RefreshButton scope="notifications" />
	{/snippet}

	<RecordTable
		label={m.notif_subs_title()}
		testid="subscriptions"
		items={push.subscriptions}
		empty={{
			icon: BellOffIcon,
			title: m.notif_subs_empty_title(),
			description: m.notif_subs_empty_desc()
		}}
		rowKey={(s: Subscription) => s.id}
		row={(s: Subscription) => ({ 'data-testid': 'subscription', 'data-host': s.host })}
		columns={[
			{ label: m.notif_subs_host(), main: true, cell: hostCell },
			{
				label: m.notif_subs_agent(),
				hideBelow: 'sm',
				text: (s: Subscription) => shortUserAgent(s.userAgent)
			},
			{
				label: m.notif_subs_created(),
				hideBelow: 'md',
				text: (s: Subscription) => formatDateTime(s.createdAt)
			}
		]}
	>
		{#snippet actions(s: Subscription)}
			<ConfirmButton
				label={m.notif_subs_remove_label({ host: s.host })}
				title={m.notif_subs_remove_title()}
				description={m.notif_subs_remove_desc({ host: s.host })}
				confirmLabel={m.notif_subs_remove()}
				onconfirm={() => removeRow(s.id, s.host)}
			>
				{#snippet icon()}<Trash2Icon />{/snippet}
			</ConfirmButton>
		{/snippet}
	</RecordTable>
</SectionCard>
