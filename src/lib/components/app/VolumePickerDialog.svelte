<script lang="ts">
	// Volume picker of the container form: the named volumes to choose from, a row to create a new
	// one on the spot, and the path it mounts at; "Ekle" hands back one "name:/path" line.
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import type { VolumeOption } from '#lib/docker.js';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { fetchVolumes, requestVolume } from '#lib/docker-requests.js';
	import { track } from '#lib/loading.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		open = $bindable(false),
		onpick
	}: {
		open?: boolean;
		onpick: (line: string) => void;
	} = $props();

	let volumes = $state<VolumeOption[]>([]);
	let loading = $state(false);
	let failed = $state(false);
	let selected = $state('');
	let path = $state('/data');
	let newName = $state('');
	let creating = $state(false);
	let createError = $state<string | null>(null);

	const valid = $derived(selected !== '' && path.startsWith('/') && !/\s/.test(path));

	async function load(): Promise<void> {
		loading = true;
		failed = false;
		const list = await track(fetchVolumes());
		loading = false;
		if (list === null) {
			failed = true;
			volumes = [];
			return;
		}
		volumes = list;
		if (!volumes.some((v) => v.name === selected)) selected = '';
	}

	// every opening lists afresh; load() writes state the effect must not depend on
	whenOpened(
		() => open,
		() => void load()
	);

	async function create(): Promise<void> {
		const name = newName.trim();
		if (!name) return;
		creating = true;
		createError = null;
		const r = await track(requestVolume(name));
		creating = false;
		if (!r.ok) {
			createError = r.message;
			return;
		}
		toast.success(m.docker_volume_create_done({ name }));
		newName = '';
		await load();
		selected = name;
	}

	function add(): void {
		if (!valid) return;
		onpick(`${selected}:${path}`);
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{m.docker_volume_pick_title()}</Dialog.Title>
			<Dialog.Description>{m.docker_volume_pick_desc()}</Dialog.Description>
		</Dialog.Header>
		<div class="flex min-w-0 flex-col gap-4">
			<!-- one height whatever it shows, so the fields below stay where they are -->
			{#if volumes.length > 0}
				<ul
					class="h-56 divide-y overflow-y-auto rounded-md border"
					aria-label={m.docker_volume_pick_list()}
				>
					{#each volumes as v (v.name)}
						<li>
							<Button
								type="button"
								variant="ghost"
								class="tap h-auto w-full justify-between gap-3 rounded-none px-3 py-2 text-left whitespace-normal"
								data-testid="volume-option"
								data-name={v.name}
								aria-pressed={selected === v.name}
								onclick={() => (selected = v.name)}
							>
								<span class="min-w-0 font-mono wrap-anywhere">{v.name}</span>
								<span class="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
									{v.driver}
									<StatusBadge
										tone={v.inUse ? 'ok' : 'muted'}
										text={v.inUse ? m.docker_in_use() : m.docker_unused()}
									/>
								</span>
							</Button>
						</li>
					{/each}
				</ul>
			{:else}
				<div class="h-56 rounded-md border p-3" aria-busy={loading}>
					{#if loading}
						<Muted>{m.docker_volume_pick_loading()}</Muted>
					{:else if !failed}
						<EmptyState title={m.docker_volume_pick_empty()} />
					{/if}
				</div>
			{/if}
			<TextField
				id="docker-new-volume"
				name="newVolume"
				label={m.docker_field_new_volume()}
				help={m.docker_field_name_help()}
				error={createError ?? undefined}
				bind:value={newName}
				onkeydown={(e: KeyboardEvent) => {
					if (e.key !== 'Enter') return;
					e.preventDefault();
					void create();
				}}
			>
				{#snippet action()}
					<LoadingButton
						type="button"
						variant="secondary"
						class="tap"
						loading={creating}
						disabled={!newName.trim()}
						onclick={() => void create()}
					>
						{m.docker_volume_create_submit()}
					</LoadingButton>
				{/snippet}
			</TextField>
			<TextField
				id="docker-mount-path"
				name="mountPath"
				label={m.docker_field_mount_path()}
				help={m.docker_field_mount_path_help()}
				bind:value={path}
				required
			/>
			<FormError message={failed ? m.docker_volume_pick_failed() : undefined} />
		</div>
		<Dialog.Footer>
			<Dialog.Close>
				{#snippet child({ props })}
					<Button {...props} variant="secondary" class="tap">{m.action_cancel()}</Button>
				{/snippet}
			</Dialog.Close>
			<Button type="button" class="tap" disabled={!valid} onclick={add}>
				{m.docker_volume_pick_submit()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
