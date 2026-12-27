<script lang="ts">
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import ServerList from './ServerList.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<PageTitle section={m.nav_servers()} />

<PageHeader title={m.nav_servers()}>
	{#snippet meta()}{m.servers_page_desc()}{/snippet}
	{#snippet actions()}<DocsLink doc="servers" />{/snippet}
</PageHeader>

<ServerList servers={data.servers} />
