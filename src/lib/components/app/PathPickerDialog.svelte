<script lang="ts">
	import FileIcon from '@lucide/svelte/icons/file';
	import { untrack } from 'svelte';
	import FolderIcon from '@lucide/svelte/icons/folder';
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import { breadcrumbs } from '#lib/files.js';
	import { track } from '#lib/loading.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	type Entry = { name: string; path: string; type: 'dir' | 'file' };
	let {
		open = $bindable(false),
		title,
		description,
		start = '/',
		dirsOnly = false,
		onpick
	}: {
		open?: boolean;
		title: string;
		description?: string;
		/** Directory shown first. */
		start?: string;
		/** Files are hidden and only a directory can be picked. */
		dirsOnly?: boolean;
		onpick: (path: string) => void;
	} = $props();

	let dir = $state('/');
	let entries = $state<Entry[]>([]);
	let loading = $state(false);
	let error = $state<string | null>(null);

	async function load(path: string): Promise<void> {
		loading = true;
		error = null;
		try {
			const res = await track(fetch(`/api/files/list?path=${encodeURIComponent(path)}`));
			if (!res.ok) throw new Error(m.path_picker_error());
			const data = (await res.json()) as { path: string; entries: Entry[] };
			dir = data.path;
			entries = dirsOnly ? data.entries.filter((e) => e.type === 'dir') : data.entries;
		} catch (e) {
			error = e instanceof Error ? e.message : m.path_picker_error();
			entries = [];
		} finally {
			loading = false;
		}
	}

	// every opening starts from `start`; load() writes state the effect must not depend on
	$effect(() => {
		if (open) {
			const from = start;
			untrack(() => void load(from));
		}
	});

	function pick(path: string): void {
		onpick(path);
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			{#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
		</Dialog.Header>
		<Breadcrumb.Root>
			<Breadcrumb.List>
				{#each breadcrumbs(dir) as crumb, i (crumb.path)}
					{#if i > 0}<Breadcrumb.Separator />{/if}
					<Breadcrumb.Item>
						{#if i === breadcrumbs(dir).length - 1}
							<Breadcrumb.Page class="tap inline-flex items-center break-all">
								{crumb.name}
							</Breadcrumb.Page>
						{:else}
							<button
								type="button"
								class="tap inline-flex items-center break-all hover:text-foreground"
								onclick={() => void load(crumb.path)}
							>
								{crumb.name}
							</button>
						{/if}
					</Breadcrumb.Item>
				{/each}
			</Breadcrumb.List>
		</Breadcrumb.Root>
		<FormError message={error ?? undefined} />
		<div class="max-h-[50vh] min-h-40 overflow-auto rounded-md border" aria-busy={loading}>
			{#if entries.length === 0 && !loading}
				<EmptyState title={m.path_picker_empty()} />
			{:else}
				<Table.Root aria-label={m.path_picker_list()} data-testid="path-picker-list">
					<Table.Body>
						{#each entries as e (e.path)}
							<Table.Row data-testid="path-picker-entry" data-type={e.type}>
								<Table.Cell class="p-0">
									<button
										type="button"
										class="tap flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-sm break-all hover:bg-muted"
										onclick={() => (e.type === 'dir' ? void load(e.path) : pick(e.path))}
									>
										{#if e.type === 'dir'}
											<FolderIcon class="size-4 shrink-0 text-muted-foreground" />
										{:else}
											<FileIcon class="size-4 shrink-0 text-muted-foreground" />
										{/if}
										{e.name}
									</button>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		</div>
		<Dialog.Footer>
			<Button variant="outline" class="tap" onclick={() => (open = false)}>
				{m.action_cancel()}
			</Button>
			<Button class="tap" disabled={loading || error !== null} onclick={() => pick(dir)}>
				{m.path_picker_pick_dir({ path: dir })}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
