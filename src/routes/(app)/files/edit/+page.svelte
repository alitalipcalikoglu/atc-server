<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import { enhance } from '$app/forms';
	import { tick, untrack } from 'svelte';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import { EDIT_MAX_BYTES, baseName, downloadHref, filesHref, parentPath } from '#lib/files.js';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);
	const name = $derived(baseName(data.path));
	const back = $derived(href(data.back ?? filesHref(parentPath(data.path))));

	// the editor owns its text: saving updates the baseline locally, no reload of the page data
	let content = $state(untrack(() => data.content));
	let saved = $state(untrack(() => data.content));
	let mtime = $state(untrack(() => data.mtime));
	let busy = $state(false);
	let error = $state<string | null>(null);
	let conflict = $state(false);
	let force = $state(false);
	let form: HTMLFormElement | undefined = $state();

	const lines = $derived(content === '' ? 0 : content.split('\n').length);
	const dirty = $derived(content !== saved);

	async function overwrite(): Promise<void> {
		force = true;
		await tick();
		form?.requestSubmit();
	}
</script>

<PageTitle section={`${name} · ${m.nav_files()}`} />

<PageHeader title={name} {back}>
	{#snippet meta()}
		{#if data.state === 'text'}{m.files_edit_meta({
				size: formatBytes(data.size),
				lines
			})}{:else}{data.path}{/if}
	{/snippet}
	{#snippet actions()}
		{#if !data.loadError && !data.agentDown}
			<Button href={downloadHref(data.path)} variant="secondary" class="tap">
				<DownloadIcon />{m.files_download()}
			</Button>
			{#if data.state === 'text'}
				<LoadingButton
					type="submit"
					form="files-edit-form"
					class="tap"
					loading={busy}
					disabled={!dirty}
				>
					{busy ? m.action_saving() : m.action_save()}
				</LoadingButton>
			{/if}
		{/if}
	{/snippet}
</PageHeader>

{#if data.agentDown}
	<AgentDownAlert path={data.socketPath} />
{:else if data.loadError}
	<FormError title={m.files_load_failed()} message={data.loadError} />
{:else if data.state === 'binary'}
	<EmptyState title={m.files_edit_binary_title()} description={m.files_edit_binary_desc()} />
{:else if data.state === 'too_large'}
	<EmptyState
		title={m.files_edit_toolarge_title()}
		description={m.files_edit_toolarge_desc({
			limit: formatBytes(EDIT_MAX_BYTES),
			size: formatBytes(data.size)
		})}
	/>
{:else if data.state === 'image'}
	<Card.Root>
		<Card.Content class="flex justify-center">
			<img
				src={downloadHref(data.path, true)}
				alt={m.files_edit_image_alt({ name })}
				class="max-h-[70vh] max-w-full object-contain"
			/>
		</Card.Content>
	</Card.Root>
{:else}
	<FormError message={error ?? undefined} />
	{#if conflict}
		<div class="flex min-w-0 flex-wrap items-center gap-3" data-testid="save-conflict">
			<ConfirmButton
				label={m.files_edit_force()}
				title={m.files_edit_force_title()}
				description={m.files_edit_force_desc()}
				confirmLabel={m.files_edit_force_confirm()}
				onconfirm={overwrite}
			/>
		</div>
	{/if}
	<form
		bind:this={form}
		id="files-edit-form"
		method="POST"
		action={`?path=${encodeURIComponent(data.path)}&/save`}
		enctype="multipart/form-data"
		class="relative min-w-0"
		use:enhance={() => {
			busy = true;
			error = null;
			const sent = content;
			return ({ result }) => {
				busy = false;
				const r = result.type === 'success' ? result.data : undefined;
				if (r?.ok) {
					saved = sent;
					mtime = String(r.mtime);
					conflict = false;
					toast.success(m.files_edit_saved({ name }));
				} else if (r) {
					error = String(r.error);
					conflict = r.conflict === true;
				} else {
					error = m.files_error_invalid();
				}
				force = false;
			};
		}}
	>
		<input type="hidden" name="path" value={data.path} />
		<input type="hidden" name="expectedMtime" value={mtime} />
		<input type="hidden" name="force" value={force ? '1' : '0'} />
		<Label for="files-editor" class="sr-only">{m.files_edit_content()}</Label>
		<Textarea
			id="files-editor"
			name="content"
			bind:value={content}
			spellcheck="false"
			class="min-h-[60vh] font-mono"
			data-testid="editor"
		/>
	</form>
{/if}
