<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	type Source =
		{ kind: 'git'; url: string; branch: string; publicKey: string } | { kind: 'archive' } | null;

	let {
		siteName,
		source,
		onjob,
		onarchive
	}: {
		siteName: string;
		source: Source;
		onjob: (jobId: string) => void;
		onarchive: () => void;
	} = $props();

	const git = $derived(source?.kind === 'git' ? source : null);
	let url = $state(untrack(() => (source?.kind === 'git' ? source.url : '')));
	let branch = $state(untrack(() => (source?.kind === 'git' ? source.branch : 'main')));
	let saving = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});
	let confirming = $state(false);

	const act = (name: string): string => `${page.url.search ? `${page.url.search}&` : '?'}/${name}`;

	async function copyKey(key: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(key);
			toast.success(m.sites_key_copied());
		} catch {
			toast.error(m.sites_key_copy_failed());
		}
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_source_title()}</h2></Card.Title>
		<Card.Description>{m.sites_source_desc()}</Card.Description>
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
				id="site-source-url"
				name="url"
				label={m.sites_source_url()}
				help={m.sites_source_url_help()}
				error={fieldErrors.url}
				bind:value={url}
				required
			/>
			<TextField
				id="site-source-branch"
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
