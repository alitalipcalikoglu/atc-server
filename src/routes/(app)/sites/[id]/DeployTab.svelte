<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import GitSourceCard from '#lib/components/app/GitSourceCard.svelte';
	import AutoDeployCard from '#lib/components/app/AutoDeployCard.svelte';
	import type { HookView } from '#lib/server/apps/deploy-hook-actions.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import type { DeploySource } from '#lib/apps.js';
	import type { AccountOption } from '#lib/git-accounts.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import BuildCard from './BuildCard.svelte';
	import type { SiteBuildView } from '#lib/site-build.js';
	import { act } from '#lib/action-url.js';

	let {
		siteName,
		source,
		accounts,
		hook,
		build,
		runtimes,
		onjob,
		onarchive
	}: {
		siteName: string;
		source: DeploySource;
		accounts: readonly AccountOption[];
		hook: HookView | null;
		build: SiteBuildView | null;
		/** Installed Node versions. */
		runtimes: readonly string[];
		onjob: (jobId: string) => void;
		onarchive: () => void;
	} = $props();

	const git = $derived(source?.kind === 'git' ? source : null);
	let confirming = $state(false);
</script>

<GitSourceCard
	{source}
	{accounts}
	folder={!build?.on}
	description={m.sites_source_desc()}
	idPrefix="site"
/>

{#if build}<BuildCard {build} {runtimes} />{/if}

{#if hook}<AutoDeployCard {hook} branch={git?.branch ?? null} />{/if}

<SectionCard
	title={m.sites_deploy_title()}
	description={m.sites_deploy_desc()}
	contentClass="flex-row flex-wrap items-center gap-2"
>
	<Button type="button" class="tap" disabled={!git} onclick={() => (confirming = true)}>
		{m.sites_deploy_git()}
	</Button>
	<Button type="button" variant="secondary" class="tap" onclick={onarchive}>
		{m.sites_deploy_archive()}
	</Button>
	{#if !git}
		<p class="w-full text-sm text-muted-foreground">{m.sites_deploy_no_source()}</p>
	{/if}
</SectionCard>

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
