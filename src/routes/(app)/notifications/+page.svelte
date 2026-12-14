<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import { NOTIFICATION_TABS, type ActiveNotice } from '#lib/notifications.js';
	import { tabLabels } from '#lib/notification-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import BrowserTab from './BrowserTab.svelte';
	import ChannelsTab from './ChannelsTab.svelte';
	import EventsTab from './EventsTab.svelte';
	import NotificationDialogs from './NotificationDialogs.svelte';
	import RulesTab from './RulesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let active = $state<ActiveNotice>(null);

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_notifications()}`} />

<PageHeader title={m.nav_notifications()}>
	{#snippet meta()}{m.notif_desc()}{/snippet}
	{#snippet actions()}
		{#if data.tab === 'channels' && data.channels && data.channels.length > 0}
			<Button class="tap" onclick={() => (active = { kind: 'add' })}>
				{m.notif_channel_add()}
			</Button>
		{:else if data.tab === 'events'}
			<Button class="tap" onclick={() => (active = { kind: 'testEvent' })}>
				{m.notif_test_event_open()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<Tabs.Root value={data.tab} onValueChange={selectTab}>
	<Tabs.List class="max-w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto">
		{#each NOTIFICATION_TABS as t (t)}
			<Tabs.Trigger value={t} class="tap h-9 flex-none">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</Tabs.List>
	{#each NOTIFICATION_TABS as t (t)}
		<Tabs.Content value={t} class="flex flex-col gap-section">
			{#if data.tab === t}
				{#if t === 'channels' && data.channels}
					<ChannelsTab channels={data.channels} bind:active />
				{:else if t === 'rules' && data.rules}
					<RulesTab rules={data.rules} />
				{:else if t === 'events' && data.events}
					<EventsTab events={data.events} severity={data.severity} />
				{:else if t === 'browser' && data.push}
					<BrowserTab push={data.push} />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<NotificationDialogs bind:active channels={data.channels ?? []} />
