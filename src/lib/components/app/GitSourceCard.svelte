<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toastSaved } from '#lib/saved-toast.js';
	import { toast } from '#lib/toast.js';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import RepoIcon from '@lucide/svelte/icons/folder-git-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import SourceFields from '#lib/components/app/SourceFields.svelte';
	import { sourceValues, type DeploySource } from '#lib/apps.js';
	import type { AccountOption } from '#lib/git-accounts.js';
	import * as m from '#lib/paraglide/messages.js';
	import { copyText } from '#lib/clipboard.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import { act } from '#lib/action-url.js';

	let {
		source,
		accounts,
		description,
		idPrefix,
		folder = false
	}: {
		source: DeploySource;
		/** Accounts a repository can be picked from. */
		accounts: readonly AccountOption[];
		/** Asks which folder of the repository is published (sites). */
		folder?: boolean;
		description: string;
		/** Distinguishes element ids when the card appears on several pages. */
		idPrefix: string;
	} = $props();

	const git = $derived(source?.kind === 'git' ? source : null);
	let values = $state(untrack(() => sourceValues(source)));
	let folderValue = $state(untrack(() => git?.folder ?? ''));
	const send = new FormSubmit({
		// saved, but something of the old repository stayed: said in its place, and it stays on screen
		onok: (data) => toastSaved(data, m.sites_source_saved())
	});

	async function copyKey(key: string): Promise<void> {
		try {
			await copyText(key);
			toast.success(m.sites_key_copied());
		} catch {
			toast.error(m.sites_key_copy_failed());
		}
	}
</script>

<SectionCard title={m.sites_source_title()} {description} layout="stack">
	<form
		method="POST"
		action={act('source')}
		class="flex min-w-0 flex-col gap-4"
		use:enhance={send.enhance}
	>
		<FormError message={send.error ?? undefined} />
		<SourceFields bind:values {accounts} errors={send.fieldErrors} idPrefix="{idPrefix}-source" />
		{#if folder}
			<TextField
				id="{idPrefix}-source-folder"
				name="folder"
				label={m.sites_source_folder()}
				help={m.sites_source_folder_help()}
				error={send.fieldErrors.folder}
				bind:value={folderValue}
			/>
		{:else if git?.folder}
			<!-- not asked for while the site is built, and kept for when it is not -->
			<input type="hidden" name="folder" value={git.folder} />
		{/if}
		<div>
			<LoadingButton type="submit" variant="secondary" class="tap" loading={send.busy}>
				{m.sites_source_save()}
			</LoadingButton>
		</div>
	</form>
	<!-- below the form: gone from above it, it moved the page under the finger once a source was saved -->
	{#if source?.kind === 'archive'}
		<Muted>{m.sites_source_archive()}</Muted>
	{:else if !git}
		<Muted>{m.sites_source_none()}</Muted>
	{/if}
	{#if git?.repo}
		<div class="flex min-w-0 flex-wrap items-center gap-2 text-sm" data-testid="source-repo">
			<span class="text-muted-foreground">{m.apps_source_repo()}</span>
			{#if git.webUrl}
				<a
					class="tap inline-flex min-w-0 items-center gap-1 font-medium wrap-anywhere hover:underline"
					href={git.webUrl}
					target="_blank"
					rel="noopener"
				>
					<RepoIcon class="size-4 shrink-0" />{git.repo}
				</a>
			{:else}
				<span class="font-medium wrap-anywhere">{git.repo}</span>
			{/if}
		</div>
	{/if}
	{#if git?.publicKey}
		{@const key = git.publicKey}
		<div class="flex min-w-0 flex-col gap-2" data-testid="deploy-key">
			<h3 class="text-sm font-medium">{m.sites_key_title()}</h3>
			<Muted>{m.sites_key_desc()}</Muted>
			<pre
				class="min-w-0 rounded-md border bg-muted p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">{key}</pre>
			<div>
				<Button type="button" variant="secondary" class="tap" onclick={() => void copyKey(key)}>
					<CopyIcon />{m.sites_key_copy()}
				</Button>
			</div>
		</div>
	{/if}
</SectionCard>
