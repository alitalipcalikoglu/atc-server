<script lang="ts">
	// The file editor in a window, over the list it was opened from: a text file to change and save,
	// an image to look at, anything else to download. Closing with unsaved text asks first.
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { enhance } from '$app/forms';
	import { onMount, tick, untrack } from 'svelte';
	import { guardUnsaved } from '#lib/unsaved.js';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { EDIT_MAX_BYTES, baseName, downloadHref } from '#lib/files.js';
	import { formatBytes } from '#lib/format.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { EditFile } from '#lib/server/host/file-edit.js';

	let {
		path = $bindable(null),
		onsaved
	}: {
		/** The file to open; null closes the window. */
		path: string | null;
		onsaved?: () => void;
	} = $props();

	let file = $state.raw<EditFile | null>(null);
	const name = $derived(file ? baseName(file.path) : '');

	// the window opens with the file in it, so it never changes its size while one loads
	$effect(() => {
		const wanted = path;
		untrack(() => {
			file = null;
			if (wanted !== null) void read(wanted);
		});
	});
	async function read(wanted: string): Promise<void> {
		try {
			const url = `/api/files/read?path=${encodeURIComponent(wanted)}`;
			const got = await getJson<Replies['files/read']>(url);
			if (path !== wanted) return;
			content = saved = got.content;
			mtime = got.mtime;
			version = got.version;
			conflict = force = false;
			send.error = null;
			file = got;
		} catch {
			if (path !== wanted) return;
			path = null;
			toast.error(m.files_load_failed());
		}
	}

	// the editor owns its text: saving updates the baseline locally, the file is not read again
	let content = $state('');
	let saved = $state('');
	let mtime = $state('');
	let version = $state('');
	let sent = '';
	const send = new FormSubmit({
		refresh: 'never',
		onstart: () => (sent = content),
		onok: (data) => {
			saved = sent;
			mtime = String(data.mtime);
			version = typeof data.version === 'string' ? data.version : '';
			conflict = false;
			force = false;
			toast.success(m.files_edit_saved({ name }));
			onsaved?.();
		},
		onerror: (_, data) => {
			conflict = data?.conflict === true;
			force = false;
		}
	});
	let conflict = $state(false);
	let force = $state(false);
	let form: HTMLFormElement | undefined = $state();

	const lines = $derived(content === '' ? 0 : content.split('\n').length);
	const dirty = $derived(content !== saved);
	onMount(() => guardUnsaved(() => path !== null && dirty));
	let leaving = $state(false);

	function close(): void {
		if (dirty) leaving = true;
		else path = null;
	}
	async function overwrite(): Promise<void> {
		force = true;
		await tick();
		form?.requestSubmit();
	}
</script>

<Dialog.Root bind:open={() => file !== null, (open) => !open && close()}>
	<Dialog.Content size="lg" phoneFull data-testid="file-editor">
		{#if file}
			<Dialog.Header>
				<Dialog.Title class="wrap-anywhere">{name}</Dialog.Title>
				<Dialog.Description class="wrap-anywhere">
					{#if file.state === 'text' && !file.loadError && !file.agentDown}
						{m.files_edit_meta({ size: formatBytes(file.size), lines })}
					{:else}
						{file.path}
					{/if}
				</Dialog.Description>
			</Dialog.Header>
			{#if file.agentDown}
				<AgentDownAlert path={file.socketPath} />
			{:else if file.loadError}
				<FormError title={m.files_load_failed()} message={file.loadError} />
			{:else if file.state === 'binary'}
				<EmptyState title={m.files_edit_binary_title()} description={m.files_edit_binary_desc()} />
			{:else if file.state === 'encoding'}
				<EmptyState
					title={m.files_edit_encoding_title()}
					description={m.files_edit_encoding_desc()}
				/>
			{:else if file.state === 'too_large'}
				<EmptyState
					title={m.files_edit_toolarge_title()}
					description={m.files_edit_toolarge_desc({
						limit: formatBytes(EDIT_MAX_BYTES),
						size: formatBytes(file.size)
					})}
				/>
			{:else if file.state === 'image'}
				<Card.Root>
					<Card.Content class="flex justify-center">
						<img
							src={downloadHref(file.path, true)}
							alt={m.files_edit_image_alt({ name })}
							class="max-h-[70vh] max-w-full object-contain"
						/>
					</Card.Content>
				</Card.Root>
			{:else}
				<FormError message={send.error ?? undefined} />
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
					action={routeAction('/files', 'save')}
					enctype="multipart/form-data"
					class="relative min-w-0"
					use:enhance={send.enhance}
				>
					<input type="hidden" name="path" value={file.path} />
					<input type="hidden" name="expectedMtime" value={mtime} />
					<input type="hidden" name="expectedVersion" value={version} />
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
			{#if !file.loadError && !file.agentDown}
				<div class="flex flex-wrap justify-end gap-2">
					<Button href={downloadHref(file.path)} variant="secondary" class="tap">
						<DownloadIcon />{m.files_download()}
					</Button>
					{#if file.state === 'text'}
						<LoadingButton
							type="submit"
							form="files-edit-form"
							class="tap"
							loading={send.busy}
							disabled={!dirty}
						>
							{send.busy ? m.action_saving() : m.action_save()}
						</LoadingButton>
					{/if}
				</div>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>

<ConfirmButton
	bind:open={leaving}
	trigger={false}
	label={m.files_edit_leave()}
	title={m.files_edit_leave_title({ name })}
	description={m.files_edit_leave_desc()}
	confirmLabel={m.files_edit_leave()}
	onconfirm={() => {
		path = null;
	}}
/>
