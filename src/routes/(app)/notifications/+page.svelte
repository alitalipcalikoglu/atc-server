<script lang="ts">
	import DocsLink from '#lib/components/app/DocsLink.svelte';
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
	import PageTabs from '#lib/components/app/PageTabs.svelte';

	let { data }: PageProps = $props();

	let active = $state<ActiveNotice>(null);
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_notifications()}`} />

<PageHeader title={m.nav_notifications()}>
	{#snippet meta()}{m.notif_desc()}{/snippet}
	{#snippet actions()}<DocsLink doc="notifications" tab={data.tab} />{/snippet}
</PageHeader>

<PageTabs tabs={NOTIFICATION_TABS} labels={tabLabels} value={data.tab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'channels' && data.channels}
			<ChannelsTab channels={data.channels} bind:active />
		{:else if t === 'rules' && data.rules && data.heartbeat}
			<RulesTab rules={data.rules} heartbeat={data.heartbeat} />
		{:else if t === 'events' && data.events}
			<EventsTab events={data.events} severity={data.severity} bind:active />
		{:else if t === 'browser' && data.push}
			<BrowserTab push={data.push} />
		{/if}
	{/snippet}
</PageTabs>

<NotificationDialogs bind:active channels={data.channels ?? []} />
