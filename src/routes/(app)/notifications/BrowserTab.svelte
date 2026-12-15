<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import BellOffIcon from '@lucide/svelte/icons/bell-off';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { shortUserAgent, urlBase64ToBytes } from '#lib/notifications.js';
	import { formatDateTime } from '#lib/format.js';
	import { postAction } from '#lib/post-action.js';
	import type { PushView } from '#lib/server/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';

	let { push }: { push: PushView } = $props();

	type PushState = 'checking' | 'unsupported' | 'denied' | 'off' | 'on';
	let pushState = $state<PushState>('checking');
	let busy = $state(false);
	let busyId = $state<string | null>(null);

	const supported = (): boolean =>
		'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

	async function currentSubscription(): Promise<PushSubscription | null> {
		const reg = await navigator.serviceWorker.ready;
		return reg.pushManager.getSubscription();
	}

	async function refresh(): Promise<void> {
		if (!supported()) {
			pushState = 'unsupported';
			return;
		}
		if (Notification.permission === 'denied') {
			pushState = 'denied';
			return;
		}
		try {
			const sub = await currentSubscription();
			if (!sub) {
				pushState = 'off';
				return;
			}
			const res = await fetch('/api/push');
			const body = (await res.json()) as { endpoints: string[] };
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
		const reg = await navigator.serviceWorker.ready;
		const sub =
			(await reg.pushManager.getSubscription()) ??
			(await reg.pushManager.subscribe({
				userVisibleOnly: true,
				applicationServerKey: urlBase64ToBytes(push.publicKey)
			}));
		const json = sub.toJSON();
		const res = await fetch('/api/push', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys })
		});
		if (!res.ok) throw new Error(m.notif_push_error());
		toast.success(m.notif_push_on_done());
	}
	async function unsubscribe(): Promise<void> {
		const sub = await currentSubscription();
		if (sub) {
			await fetch('/api/push', {
				method: 'DELETE',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ endpoint: sub.endpoint })
			});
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
			toast.error(e instanceof Error && e.message ? e.message : m.notif_push_error());
		}
		await refresh();
		await invalidateAll();
		busy = false;
	}

	async function removeRow(id: string, host: string): Promise<void> {
		busyId = id;
		const r = await postAction(actionUrl(page.url.search, 'pushRemove'), { id });
		busyId = null;
		if (r.ok) toast.success(m.notif_push_removed({ host }));
		else toast.error(r.error);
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

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.notif_push_title()}</h2></Card.Title>
		<Card.Description>{m.notif_push_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="divide-y">
		<div data-testid="push-state" data-state={pushState}>
			<SettingRow label={m.notif_push_switch()} description={stateText}>
				{#snippet control()}
					<Switch
						bind:checked={() => pushState === 'on', (v) => void toggle(v)}
						disabled={busy ||
							pushState === 'checking' ||
							pushState === 'unsupported' ||
							pushState === 'denied'}
						aria-label={m.notif_push_switch()}
					/>
				{/snippet}
			</SettingRow>
		</div>
		<SettingRow label={m.notif_push_key()} description={m.notif_push_key_desc()}>
			{#snippet control()}
				<code class="min-w-0 truncate text-sm" data-testid="vapid-key">
					{push.publicKey.slice(0, 24)}…
				</code>
				<CopyButton value={push.publicKey} label={m.notif_push_key()} />
			{/snippet}
		</SettingRow>
	</Card.Content>
</Card.Root>

<Card.Root>
	<ListHeader
		title={m.notif_subs_title()}
		description={m.notif_subs_desc({ count: push.subscriptions.length })}
	>
		<RefreshButton scope="notifications" />
	</ListHeader>
	<Card.Content>
		{#if push.subscriptions.length === 0}
			<div data-testid="no-subscriptions">
				<EmptyState
					icon={BellOffIcon}
					title={m.notif_subs_empty_title()}
					description={m.notif_subs_empty_desc()}
				/>
			</div>
		{:else}
			<div class="divide-y" data-testid="subscriptions">
				{#each push.subscriptions as s (s.id)}
					<div
						class="flex min-w-0 flex-col gap-2 py-3"
						data-testid="subscription"
						data-host={s.host}
					>
						<div class="min-w-0">
							<KeyValue
								items={[
									{ label: m.notif_subs_host(), value: s.host, mono: true },
									{ label: m.notif_subs_agent(), value: shortUserAgent(s.userAgent) },
									{ label: m.notif_subs_created(), value: formatDateTime(s.createdAt) }
								]}
							/>
						</div>
						<div class="self-end">
							<DangerIconButton
								label={m.notif_subs_remove_label({ host: s.host })}
								disabled={busyId === s.id}
								onclick={() => void removeRow(s.id, s.host)}
							/>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</Card.Content>
</Card.Root>
