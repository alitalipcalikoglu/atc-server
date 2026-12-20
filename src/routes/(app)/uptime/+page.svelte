<script lang="ts">
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import UptimeList from './UptimeList.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<PageTitle section={m.nav_uptime()} />

<PageHeader title={m.nav_uptime()}>
	{#snippet meta()}{m.uptime_page_desc()}{/snippet}
</PageHeader>

<UptimeList checks={data.checks} targets={data.targets} keepDays={data.keepDays} />
