<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import GithubIcon from '@lucide/svelte/icons/folder-git-2';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import type { DeploySource } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import { postAction } from '#lib/post-action.js';
	import { copyText } from '#lib/clipboard.js';

	let {
		source,
		description,
		idPrefix
	}: {
		source: DeploySource;
		description: string;
		/** Distinguishes element ids when the card appears on several pages. */
		idPrefix: string;
	} = $props();

	const git = $derived(source?.kind === 'git' ? source : null);
	let url = $state(untrack(() => (source?.kind === 'git' ? source.url : '')));
	let branch = $state(untrack(() => (source?.kind === 'git' ? source.branch : 'main')));
	let saving = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});
	let registering = $state(false);

	const act = (name: string): string => `${page.url.search ? `${page.url.search}&` : '?'}/${name}`;

	async function registerKey(repo: string): Promise<void> {
		registering = true;
		try {
			const r = await postAction(act('registerKey'), {});
			if (r.ok) toast.success(m.apps_key_register_done({ repo }));
			else toast.error(r.error);
		} finally {
			registering = false;
		}
	}

	async function copyKey(key: string): Promise<void> {
		try {
			await copyText(key);
			toast.success(m.sites_key_copied());
		} catch {
			toast.error(m.sites_key_copy_failed());
		}
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_source_title()}</h2></Card.Title>
		<Card.Description>{description}</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		{#if source?.kind === 'archive'}
			<p class="text-sm text-muted-foreground">{m.sites_source_archive()}</p>
		{:else if !git}
			<p class="text-sm text-muted-foreground">{m.sites_source_none()}</p>
		{/if}
		<form
			method="POST"
			action={act('source')}
			class="grid min-w-0 gap-4 sm:grid-cols-[2fr_1fr]"
			use:enhance={() => {
				saving = true;
				error = null;
				fieldErrors = {};
				return async ({ result, update }) => {
					saving = false;
					const data = result.type === 'success' ? result.data : undefined;
					if (data?.ok) {
						await update({ reset: false });
						toast.success(m.sites_source_saved());
					} else if (data) {
						error = typeof data.error === 'string' ? data.error : m.sites_error_invalid();
						fieldErrors = (data.fieldErrors as Record<string, string> | undefined) ?? {};
					}
				};
			}}
		>
			<div class="sm:col-span-2"><FormError message={error ?? undefined} /></div>
			<TextField
				id="{idPrefix}-source-url"
				name="url"
				label={m.sites_source_url()}
				help={m.sites_source_url_help()}
				error={fieldErrors.url}
				bind:value={url}
				required
			/>
			<TextField
				id="{idPrefix}-source-branch"
				name="branch"
				label={m.sites_source_branch()}
				error={fieldErrors.branch}
				bind:value={branch}
				required
			/>
			<div class="sm:col-span-2">
				<LoadingButton type="submit" variant="secondary" class="tap" loading={saving}>
					{m.sites_source_save()}
				</LoadingButton>
			</div>
		</form>
		{#if git?.repo}
			<div class="flex min-w-0 flex-wrap items-center gap-2 text-sm" data-testid="source-repo">
				<span class="text-muted-foreground">{m.apps_source_repo()}</span>
				<a
					class="tap inline-flex items-center gap-1 font-medium hover:underline"
					href="https://github.com/{git.repo}"
					target="_blank"
					rel="noopener"
				>
					<GithubIcon class="size-4" />{git.repo}
				</a>
				{#if git.keyRegistered}
					<StatusBadge tone="ok" text={m.apps_key_registered()} />
				{:else}
					<LoadingButton
						type="button"
						variant="secondary"
						class="tap"
						loading={registering}
						onclick={() => void registerKey(git.repo!)}
					>
						{m.apps_key_register()}
					</LoadingButton>
				{/if}
			</div>
		{/if}
		{#if git?.publicKey}
			{@const key = git.publicKey}
			<div class="flex min-w-0 flex-col gap-2" data-testid="deploy-key">
				<h3 class="text-sm font-medium">{m.sites_key_title()}</h3>
				<p class="text-sm text-muted-foreground">{m.sites_key_desc()}</p>
				<pre
					class="min-w-0 rounded-md border bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap">{key}</pre>
				<div>
					<Button type="button" variant="secondary" class="tap" onclick={() => void copyKey(key)}>
						<CopyIcon />{m.sites_key_copy()}
					</Button>
				</div>
			</div>
		{/if}
	</Card.Content>
</Card.Root>
