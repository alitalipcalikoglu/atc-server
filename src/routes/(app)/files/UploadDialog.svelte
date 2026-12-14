<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatBytes } from '#lib/format.js';
	import { joinPath, uploadHref } from '#lib/files.js';
	import * as m from '#lib/paraglide/messages.js';

	type State = 'queued' | 'uploading' | 'done' | 'error' | 'skipped';
	type Item = { id: number; file: File; state: State; loaded: number; error: string };

	let { open = $bindable(false), dir }: { open?: boolean; dir: string } = $props();

	let items = $state<Item[]>([]);
	let dragging = $state(false);
	let conflict = $state<{ name: string; resolve: (overwrite: boolean) => void } | null>(null);
	let counter = 0;
	let running = false;
	let picker: HTMLInputElement | null = $state(null);

	type Reply = { status: number; message: string };

	function put(item: Item, overwrite: boolean): Promise<Reply> {
		return new Promise((done) => {
			const xhr = new XMLHttpRequest();
			xhr.open('PUT', uploadHref(joinPath(dir, item.file.name), item.file.size, overwrite));
			xhr.upload.onprogress = (e) => (item.loaded = e.loaded);
			xhr.onload = () => {
				let message: string;
				try {
					message = (JSON.parse(xhr.responseText) as { message?: string }).message ?? '';
				} catch {
					message = xhr.responseText.slice(0, 200);
				}
				done({ status: xhr.status, message });
			};
			xhr.onerror = () => done({ status: 0, message: '' });
			xhr.send(item.file);
		});
	}

	const askOverwrite = (name: string): Promise<boolean> =>
		new Promise((resolve) => (conflict = { name, resolve }));

	async function send(item: Item): Promise<void> {
		item.state = 'uploading';
		item.loaded = 0;
		let reply = await put(item, false);
		if (reply.status === 409) {
			if (!(await askOverwrite(item.file.name))) {
				item.state = 'skipped';
				return;
			}
			item.loaded = 0;
			reply = await put(item, true);
		}
		if (reply.status >= 200 && reply.status < 300) {
			item.loaded = item.file.size;
			item.state = 'done';
		} else {
			item.state = 'error';
			item.error = reply.message || String(reply.status);
		}
	}

	async function pump(): Promise<void> {
		if (running) return;
		running = true;
		try {
			// the list grows while we iterate: files added mid-run are picked up too
			for (const item of items) if (item.state === 'queued') await send(item);
		} finally {
			running = false;
			await invalidateAll();
		}
	}

	function add(list: FileList | null): void {
		if (!list?.length) return;
		for (const file of list)
			items.push({ id: counter++, file, state: 'queued', loaded: 0, error: '' });
		if (picker) picker.value = '';
		void pump();
	}

	const tone = {
		queued: 'muted',
		uploading: 'info',
		done: 'ok',
		error: 'err',
		skipped: 'warn'
	} as const;
	const label: Record<State, () => string> = {
		queued: m.files_upload_waiting,
		uploading: m.files_upload_running,
		done: m.files_upload_done,
		error: m.files_upload_failed,
		skipped: m.files_upload_skipped
	};
	const percent = (i: Item): number =>
		i.file.size ? Math.round((100 * i.loaded) / i.file.size) : 100;

	$effect(() => {
		if (!open) return;
		// finished rows of an earlier opening are cleared
		untrack(() => {
			items = items.filter((i) => i.state === 'queued' || i.state === 'uploading');
		});
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{m.files_upload_title()}</Dialog.Title>
			<Dialog.Description>{m.files_upload_desc({ dir })}</Dialog.Description>
		</Dialog.Header>
		<div class="grid min-w-0 gap-4">
			<div
				role="group"
				aria-label={m.files_upload_drop()}
				data-testid="upload-zone"
				class={[
					'grid min-w-0 gap-2 rounded-md border-2 border-dashed p-4',
					dragging ? 'border-primary bg-muted' : 'border-border'
				]}
				ondragover={(e) => {
					e.preventDefault();
					dragging = true;
				}}
				ondragleave={() => (dragging = false)}
				ondrop={(e) => {
					e.preventDefault();
					dragging = false;
					add(e.dataTransfer?.files ?? null);
				}}
			>
				<p class="text-sm">{m.files_upload_drop()}</p>
				<input
					id="files-upload-input"
					type="file"
					multiple
					bind:this={picker}
					class="sr-only"
					aria-label={m.files_upload_pick()}
					onchange={(e: Event & { currentTarget: HTMLInputElement }) => add(e.currentTarget.files)}
				/>
				<Button type="button" variant="secondary" class="tap w-fit" onclick={() => picker?.click()}>
					{m.files_upload_pick()}
				</Button>
			</div>
			{#if items.length}
				<ul class="grid max-h-64 min-w-0 gap-3 overflow-auto" data-testid="upload-list">
					{#each items as item (item.id)}
						<li class="grid min-w-0 gap-1" data-testid="upload-item">
							<div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
								<span class="min-w-0 text-sm break-all">
									{item.file.name}
									<span class="text-muted-foreground">({formatBytes(item.file.size)})</span>
								</span>
								<StatusBadge tone={tone[item.state]} text={label[item.state]()} />
							</div>
							<Progress
								value={percent(item)}
								max={100}
								aria-label={m.files_upload_progress({ name: item.file.name })}
							/>
							{#if item.state === 'error'}
								<p class="text-sm text-destructive" role="alert">
									{m.files_upload_error({ error: item.error })}
								</p>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			<div class="flex justify-end">
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">{m.files_job_close()}</Button>
					{/snippet}
				</Dialog.Close>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

<AlertDialog.Root
	open={conflict !== null}
	onOpenChange={(v) => {
		if (!v && conflict) {
			conflict.resolve(false);
			conflict = null;
		}
	}}
>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>
				{m.files_upload_overwrite_title({ name: conflict?.name ?? '' })}
			</AlertDialog.Title>
			<AlertDialog.Description>{m.files_upload_overwrite_desc()}</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>{m.files_upload_skip()}</AlertDialog.Cancel>
			<AlertDialog.Action
				class="bg-destructive text-on-accent hover:bg-destructive/90"
				onclick={() => {
					conflict?.resolve(true);
					conflict = null;
				}}
			>
				{m.files_upload_overwrite_confirm()}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
