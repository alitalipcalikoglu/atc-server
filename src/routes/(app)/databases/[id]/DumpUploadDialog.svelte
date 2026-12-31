<script lang="ts">
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import { invalidateAll } from '$app/navigation';
	import { toast } from '#lib/toast.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { putFile, uploadProblem } from '#lib/upload.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		open = $bindable(false),
		databaseId,
		extensions
	}: { open?: boolean; databaseId: string; extensions: readonly string[] } = $props();

	let file = $state<File | null>(null);
	let loaded = $state(0);
	let busy = $state(false);
	let error = $state<string | null>(null);
	const accept = $derived(extensions.map((e) => `.${e}`).join(','));
	const okName = $derived(
		file !== null && extensions.some((e) => file!.name.toLowerCase().endsWith(`.${e}`))
	);
	const percent = $derived(file && file.size ? Math.round((100 * loaded) / file.size) : 0);

	whenOpened(
		() => open,
		() => {
			file = null;
			loaded = 0;
			error = null;
		},
		// closed while it uploads: the upload is given up, not finished behind the user's back
		() => sending?.abort()
	);
	let sending: AbortController | null = null;

	async function upload(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (!file || !okName) return;
		busy = true;
		error = null;
		const mine = (sending = new AbortController());
		const reply = await putFile(
			`/api/databases/${encodeURIComponent(databaseId)}/dumps?name=${encodeURIComponent(file.name)}`,
			file,
			(n) => (loaded = n),
			mine.signal
		);
		busy = false;
		if (mine.signal.aborted) return;
		if (reply.status >= 200 && reply.status < 300) {
			toast.success(m.db_upload_done({ file: file.name }));
			open = false;
			await invalidateAll();
		} else {
			error = m.db_upload_failed({ error: uploadProblem(reply) });
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
	>
		<form onsubmit={upload} class="flex flex-col gap-4">
			<Dialog.Header>
				<Dialog.Title>{m.db_upload_title()}</Dialog.Title>
				<Dialog.Description>{m.db_upload_desc({ exts: extensions.join(', ') })}</Dialog.Description>
			</Dialog.Header>
			<FormError message={error ?? undefined} />
			<div class="flex min-w-0 flex-col gap-1.5">
				<Label for="dump-upload-file">{m.db_upload_file()}</Label>
				<Input
					id="dump-upload-file"
					type="file"
					{accept}
					disabled={busy}
					onchange={(e: Event) => (file = (e.currentTarget as HTMLInputElement).files?.[0] ?? null)}
				/>
				{#if file && !okName}
					<p class="text-sm text-destructive">
						{m.db_upload_bad_ext({ exts: extensions.join(', ') })}
					</p>
				{:else if file}
					<Muted>{formatBytes(file.size)}</Muted>
				{/if}
			</div>
			{#if busy}
				<Progress value={percent} aria-label={m.db_upload_progress()} />
			{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" class="tap" onclick={() => (open = false)}>
					{m.action_cancel()}
				</Button>
				<Button type="submit" class="tap" disabled={busy || !okName}>
					{busy ? m.db_upload_running({ percent }) : m.db_upload_submit()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
