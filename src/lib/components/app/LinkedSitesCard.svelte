<script lang="ts">
	import type { RefreshScope } from '#lib/refresh.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	// The sites that show an app or a container to the outside, on its own page.
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SiteLinks from '#lib/components/app/SiteLinks.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { LinkedSite } from '#lib/docker.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		sites,
		description,
		empty,
		testid,
		onadd,
		refreshScope
	}: {
		sites: readonly LinkedSite[];
		description: string;
		empty: { title: string; description: string };
		testid: string;
		onadd?: () => void;
		/** What its "Yenile" reloads: the page's scope; all page data when not given. */
		refreshScope?: RefreshScope;
	} = $props();
</script>

{#snippet siteCell(s: LinkedSite)}
	{s.name}
	{#if !s.enabled}
		<StatusBadge tone="muted" text={m.sites_disabled()} />
	{/if}
{/snippet}

{#snippet domainCell(s: LinkedSite)}
	<SiteLinks sites={[s]} />
{/snippet}

<SectionCard title={m.apps_sites_title()} {description} layout="stack">
	{#snippet tools()}
		<RefreshButton scope={refreshScope} />
		{#if onadd}<AddButton label={m.docker_site_add()} onclick={onadd} />{/if}
		<HeaderIconButton label={m.apps_sites_open()} icon={GlobeIcon} href={href('/sites')} />
	{/snippet}

	<RecordTable
		label={m.apps_sites_table()}
		{testid}
		items={sites}
		{empty}
		rowKey={(s: LinkedSite) => s.id}
		columns={[
			{ label: m.sites_col_site(), main: true, cell: siteCell },
			{ label: m.sites_field_domains(), cell: domainCell }
		]}
	/>
</SectionCard>
