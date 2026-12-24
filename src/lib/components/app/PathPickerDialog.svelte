<script lang="ts">
	// Picks a path on any disk: first the disk (skipped while the server has only its own), then a
	// folder on it, names only.
	import FileIcon from '@lucide/svelte/icons/file';
	import { untrack } from 'svelte';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import FolderIcon from '@lucide/svelte/icons/folder';
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import { breadcrumbsFrom, type Place } from '#lib/files.js';
	import { formatBytes } from '#lib/format.js';
	import { Latest } from '#lib/latest.js';
	import { track } from '#lib/loading.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	type Entry = { name: string; path: string; type: 'dir' | 'file' };
	let {
		open = $bindable(false),
		title,
		description,
		start = '/',
		dirsOnly = false,
		writable = false,
		onpick
	}: {
		open?: boolean;
		title: string;
		description?: string;
		/** Directory shown first. */
		start?: string;
		/** Files are hidden and only a directory can be picked. */
		dirsOnly?: boolean;
		/** Something will be written there: read-only disks cannot be chosen. */
		writable?: boolean;
		onpick: (path: string) => void;
	} = $props();

	let places = $state.raw<Place[]>([]);
	/** The chosen disk; null while the disks are listed. */
	let place = $state.raw<Place | null>(null);
	let dir = $state('/');
	let entries = $state<Entry[]>([]);
	let loading = $state(false);
	let error = $state<string | null>(null);

	/** The folder clicked last is the one shown, and the one "choose this folder" gives. */
	const listing = new Latest();
	async function load(path: string): Promise<void> {
		loading = true;
		error = null;
		try {
			const got = await listing.run(async (signal) => {
				const res = await track(
					fetch(`/api/files/list?path=${encodeURIComponent(path)}`, { signal })
				);
				if (!res.ok) throw new Error(m.path_picker_error());
				return (await res.json()) as { path: string; entries: Entry[] };
			});
			if (!got) return;
			dir = got.value.path;
			entries = dirsOnly ? got.value.entries.filter((e) => e.type === 'dir') : got.value.entries;
		} catch (e) {
			error = e instanceof Error ? e.message : m.path_picker_error();
			entries = [];
		} finally {
			if (!listing.busy) loading = false;
		}
	}

	async function begin(): Promise<void> {
		listing.cancel();
		place = null;
		entries = [];
		error = null;
		loading = true;
		try {
			const res = await track(fetch('/api/files/places'));
			if (!res.ok) throw new Error(m.path_picker_error());
			places = ((await res.json()) as { places: Place[] }).places;
			if (places.length === 1) choose(places[0], start);
		} catch (e) {
			error = e instanceof Error ? e.message : m.path_picker_error();
		} finally {
			if (!place) loading = false;
		}
	}
	function choose(p: Place, from = p.path): void {
		place = p;
		void load(from);
	}
	const nameOf = (p: Place): string => p.name ?? m.path_picker_this_server();
	const blocked = (p: Place): string | null =>
		!p.reachable ? m.path_picker_unreachable() : writable && p.readOnly ? m.rdisk_readonly() : null;
	const crumbs = $derived(place ? breadcrumbsFrom(place.path, dir) : []);

	// every opening starts over; begin() writes state the effect must not depend on
	$effect(() => {
		if (open) untrack(() => void begin());
	});

	function pick(path: string): void {
		onpick(path);
		open = false;
	}
</script>

{#snippet entry(e: Entry)}
	<button
		type="button"
		class="tap flex w-full items-center gap-2 px-1 text-left font-mono text-sm break-all hover:bg-muted"
		onclick={() => (e.type === 'dir' ? void load(e.path) : pick(e.path))}
	>
		{#if e.type === 'dir'}
			<FolderIcon class="size-4 shrink-0 text-muted-foreground" />
		{:else}
			<FileIcon class="size-4 shrink-0 text-muted-foreground" />
		{/if}
		{e.name}
	</button>
{/snippet}

{#snippet placeRow(p: Place)}
	{@const reason = blocked(p)}
	<button
		type="button"
		class="tap flex w-full flex-wrap items-center gap-x-2 px-1 text-left text-sm hover:bg-muted disabled:opacity-60"
		disabled={reason !== null}
		onclick={() => choose(p)}
	>
		<HardDriveIcon class="size-4 shrink-0 text-muted-foreground" />
		<span class="font-medium break-all">{nameOf(p)}</span>
		<span class="ml-auto text-muted-foreground">
			{reason ??
				(p.freeBytes === null ? '' : m.path_picker_free({ size: formatBytes(p.freeBytes) }))}
		</span>
	</button>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			{#if !place}
				<Dialog.Description>{m.path_picker_places_hint()}</Dialog.Description>
			{:else if description}
				<Dialog.Description>{description}</Dialog.Description>
			{/if}
		</Dialog.Header>
		{#if place}
			<Breadcrumb.Root>
				<Breadcrumb.List>
					{#each crumbs as crumb, i (crumb.path)}
						{#if i > 0}<Breadcrumb.Separator />{/if}
						<Breadcrumb.Item>
							{#if i === crumbs.length - 1}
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
		{/if}
		<FormError message={error ?? undefined} />
		<div class="max-h-[50vh] min-h-40 overflow-auto rounded-md border" aria-busy={loading}>
			{#if !place}
				<RecordTable
					headless
					label={m.path_picker_places()}
					testid="path-picker-places"
					items={places}
					rowKey={(p: Place) => p.path}
					row={(p: Place) => ({ 'data-testid': 'path-picker-place', 'data-path': p.path })}
					columns={[{ label: m.path_picker_places(), main: true, cell: placeRow }]}
				/>
			{:else if entries.length === 0 && !loading}
				<EmptyState title={dirsOnly ? m.path_picker_no_dirs() : m.path_picker_empty()} />
			{:else}
				<RecordTable
					headless
					label={m.path_picker_list()}
					testid="path-picker-list"
					items={entries}
					rowKey={(e: Entry) => e.path}
					row={(e: Entry) => ({ 'data-testid': 'path-picker-entry', 'data-type': e.type })}
					columns={[{ label: m.files_col_name(), main: true, cell: entry }]}
				/>
			{/if}
		</div>
		<Dialog.Footer>
			{#if place && places.length > 1}
				<Button variant="outline" class="tap sm:mr-auto" onclick={() => void begin()}>
					{m.path_picker_change_place()}
				</Button>
			{/if}
			<Button variant="outline" class="tap" onclick={() => (open = false)}>
				{m.action_cancel()}
			</Button>
			{#if place}
				<Button class="tap" disabled={loading || error !== null} onclick={() => pick(dir)}>
					{m.path_picker_pick_dir()}
				</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
