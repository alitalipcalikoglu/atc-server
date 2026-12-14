<script lang="ts">
	import { page } from '$app/state';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import GitSourceCard from '#lib/components/app/GitSourceCard.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import type { DeploySource } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		siteName,
		source,
		onjob,
		onarchive
	}: {
		siteName: string;
		source: DeploySource;
		onjob: (jobId: string) => void;
		onarchive: () => void;
	} = $props();

	const git = $derived(source?.kind === 'git' ? source : null);
	let confirming = $state(false);

	const act = (name: string): string => `${page.url.search ? `${page.url.search}&` : '?'}/${name}`;
</script>

<GitSourceCard {source} description={m.sites_source_desc()} idPrefix="site" />

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_deploy_title()}</h2></Card.Title>
		<Card.Description>{m.sites_deploy_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="flex-row flex-wrap items-center gap-2">
		<Button type="button" class="tap" disabled={!git} onclick={() => (confirming = true)}>
			{m.sites_deploy_git()}
		</Button>
		<Button type="button" variant="secondary" class="tap" onclick={onarchive}>
			{m.sites_deploy_archive()}
		</Button>
		{#if !git}
			<p class="w-full text-sm text-muted-foreground">{m.sites_deploy_no_source()}</p>
		{/if}
	</Card.Content>
</Card.Root>

<FormDialog
	bind:open={confirming}
	title={m.sites_deploy_confirm_title({ name: siteName })}
	description={m.sites_deploy_confirm_desc()}
	action={act('deploy')}
	submitLabel={m.sites_deploy_confirm()}
	onsuccess={(data: Record<string, unknown>) => {
		confirming = false;
		onjob(String(data.jobId));
	}}
/>
