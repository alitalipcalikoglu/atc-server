<script lang="ts">
	import { untrack } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { putFile, uploadProblem } from '#lib/upload.js';

	let {
		open = $bindable(false),
		url,
		description,
		onjob
	}: {
		open?: boolean;
		/** Upload endpoint without the query, e.g. `/api/sites/blog/archive`. */
		url: string;
		description: string;
		onjob: (jobId: string) => void;
	} = $props();

	let picker: HTMLInputElement | null = $state(null);
	let uploading = $state(false);
	let loaded = $state(0);
	let size = $state(0);
	let name = $state('');
	let error = $state<string | null>(null);

	// every opening starts clean
	$effect(() => {
		if (!open) return;
		untrack(() => {
			error = null;
			loaded = 0;
			name = '';
		});
		// closed while it uploads: the upload is given up, not deployed behind the user's back
		return () => sending?.abort();
	});
	let sending: AbortController | null = null;

	async function upload(file: File | undefined): Promise<void> {
		if (!file || uploading) return;
		uploading = true;
		error = null;
		name = file.name;
		size = file.size;
		loaded = 0;
		const mine = (sending = new AbortController());
		const reply = await putFile(
			`${url}?name=${encodeURIComponent(file.name)}`,
			file,
			(n) => (loaded = n),
			mine.signal
		);
		uploading = false;
		if (picker) picker.value = '';
		if (mine.signal.aborted) return;
		const job = (reply.body as { job?: unknown } | null)?.job;
		if (reply.status >= 200 && reply.status < 300 && typeof job === 'string') {
			open = false;
			onjob(job);
		} else if (reply.status === 409) error = m.sites_deploy_running();
		else if (reply.status === 403) error = m.sites_archive_signed_out();
		else error = m.sites_archive_failed({ error: uploadProblem(reply) });
	}

	const percent = $derived(size ? Math.round((100 * loaded) / size) : 0);
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		interactOutsideBehavior={uploading ? 'ignore' : 'close'}
		escapeKeydownBehavior={uploading ? 'ignore' : 'close'}
	>
		<Dialog.Header>
			<Dialog.Title>{m.sites_archive_title()}</Dialog.Title>
			<Dialog.Description>{description}</Dialog.Description>
		</Dialog.Header>
		<div class="grid min-w-0 gap-4">
			<FormError message={error ?? undefined} />
			<input
				type="file"
				accept=".zip,.tar,.tgz,.tar.gz"
				bind:this={picker}
				class="sr-only"
				aria-label={m.sites_archive_pick()}
				data-testid="archive-input"
				onchange={(e: Event & { currentTarget: HTMLInputElement }) =>
					void upload(e.currentTarget.files?.[0])}
			/>
			<div>
				<Button
					type="button"
					variant="secondary"
					class="tap"
					disabled={uploading}
					onclick={() => picker?.click()}
				>
					{m.sites_archive_pick()}
				</Button>
			</div>
			{#if uploading}
				<div class="grid min-w-0 gap-1" role="status">
					<span class="text-sm wrap-anywhere">{m.sites_archive_uploading({ name, percent })}</span>
					<Progress value={percent} max={100} aria-label={m.sites_archive_progress({ name })} />
				</div>
			{/if}
			<div class="flex justify-end">
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">
							{uploading ? m.action_cancel() : m.job_close()}
						</Button>
					{/snippet}
				</Dialog.Close>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
