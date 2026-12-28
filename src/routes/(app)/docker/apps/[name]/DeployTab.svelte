<script lang="ts">
	import AutoDeployCard from '#lib/components/app/AutoDeployCard.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import GitSourceCard from '#lib/components/app/GitSourceCard.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SiteCreateDialog from '#lib/components/app/SiteCreateDialog.svelte';
	import SiteLinks from '#lib/components/app/SiteLinks.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { stackSites, stackTargets } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data, onjob }: { data: PageData; onjob: (jobId: string) => void } = $props();

	const sites = $derived(data.summary ? stackSites(data.summary) : []);
	const targets = $derived(data.summary ? stackTargets(data.summary) : []);
	let confirming = $state(false);
	let adding = $state(false);
</script>

<SectionCard
	title={m.sites_deploy_title()}
	description={m.images_deploy_desc()}
	contentClass="flex-row flex-wrap items-center gap-2"
>
	<Button type="button" class="tap" onclick={() => (confirming = true)}>
		{m.sites_deploy_git()}
	</Button>
</SectionCard>

<SectionCard
	title={m.images_sites_title()}
	description={m.images_sites_desc()}
	contentClass="flex-row flex-wrap items-center gap-3"
>
	{#if sites.length}
		<SiteLinks {sites} />
	{/if}
	<Button
		type="button"
		variant="secondary"
		class="tap"
		disabled={targets.length === 0}
		onclick={() => (adding = true)}
	>
		{m.docker_site_add()}
	</Button>
	{#if targets.length === 0}
		<Muted>{m.images_sites_none()}</Muted>
	{/if}
</SectionCard>

<GitSourceCard
	source={data.source}
	accounts={data.accounts}
	description={m.images_source_desc()}
	idPrefix="image"
/>

{#if data.hook}<AutoDeployCard hook={data.hook} branch={data.source?.branch ?? null} />{/if}

<FormDialog
	bind:open={confirming}
	title={m.sites_deploy_confirm_title({ name: data.name })}
	description={m.images_deploy_confirm_desc()}
	action={act('deploy')}
	submitLabel={m.sites_deploy_confirm()}
	onjob={(id: string) => onjob(id)}
/>
{#if adding}
	<SiteCreateDialog
		bind:open={adding}
		action="createSite"
		{targets}
		containerOnly
		dnsReady={data.dnsReady}
	/>
{/if}
