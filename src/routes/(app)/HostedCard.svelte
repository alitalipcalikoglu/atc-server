<script lang="ts">
	// The user's own things at a glance: do the apps run, do the addresses answer, is there a backup.
	import { Button } from '#lib/components/ui/button/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { runState } from '#lib/backup-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import type { Hosted } from '#lib/server/panel/hosted.js';
	import * as m from '#lib/paraglide/messages.js';

	let { hosted }: { hosted: Hosted } = $props();

	/** "blog, shop and 2 more" */
	const named = (d: { count: number; names: string[] }) =>
		d.count > d.names.length
			? m.home_hosted_more({ names: d.names.join(', '), count: d.count - d.names.length })
			: d.names.join(', ');
	const apps = $derived(hosted.apps);
	const watched = $derived(hosted.watched);
</script>

{#snippet open(to: string, label: string)}
	<Button variant="secondary" class="tap" href={href(to)}>{label}</Button>
{/snippet}

<SectionCard
	title={m.home_hosted_title()}
	description={m.home_hosted_desc()}
	layout="rows"
	data-testid="home-hosted"
>
	{#snippet tools()}
		<RefreshButton scope="home" />
	{/snippet}
	<SettingRow
		label={m.nav_apps()}
		description={!apps
			? m.home_hosted_unread()
			: apps.down.count
				? m.home_hosted_apps_down({ names: named(apps.down) })
				: apps.total === 0
					? m.home_hosted_apps_none()
					: m.home_hosted_apps({ running: apps.running, total: apps.total })}
	>
		{#snippet control()}
			{#if apps?.down.count}
				<StatusBadge tone="warn" text={m.home_hosted_down({ count: apps.down.count })} />
			{:else if apps && apps.running > 0}
				<StatusBadge tone="ok" text={m.home_hosted_ok()} />
			{/if}
			{@render open('/apps', m.home_hosted_open_apps())}
		{/snippet}
	</SettingRow>
	<SettingRow
		label={m.nav_uptime()}
		description={watched.down.count
			? m.home_hosted_watched_down({ names: named(watched.down) })
			: watched.total === 0
				? m.home_hosted_watched_none()
				: m.home_hosted_watched({ total: watched.total })}
	>
		{#snippet control()}
			{#if watched.down.count}
				<StatusBadge tone="err" text={m.home_hosted_down({ count: watched.down.count })} />
			{:else if watched.total > 0}
				<StatusBadge tone="ok" text={m.home_hosted_ok()} />
			{/if}
			{@render open('/uptime', m.home_hosted_open_uptime())}
		{/snippet}
	</SettingRow>
	<SettingRow
		label={m.home_hosted_backup()}
		description={hosted.backup
			? formatDateTime(hosted.backup.startedAt)
			: m.home_hosted_backup_none()}
	>
		{#snippet control()}
			{#if hosted.backup}<StatusBadge {...runState(hosted.backup)} />{/if}
			{@render open('/backups', m.home_hosted_open_backups())}
		{/snippet}
	</SettingRow>
</SectionCard>
