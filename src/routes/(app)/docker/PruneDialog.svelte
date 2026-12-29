<script lang="ts">
	// Clears what Docker does not use any more.
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import type { Replies } from '#lib/api-replies.js';
	import { OnOpen } from '#lib/on-open.svelte.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import { toast } from '#lib/toast.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { act } from '#lib/action-url.js';
	import {
		PRUNE_KINDS,
		type Pruned,
		type PruneImpact,
		type PruneKind,
		pruneStamp,
		takesVolumes,
		type Unpruned
	} from '#lib/docker.js';
	import { formatBytes } from '#lib/format.js';
	import { pruneImpactText } from '#lib/docker-labels.js';

	let {
		open = $bindable(false),
		onleft
	}: {
		open?: boolean;
		/** What Docker did not delete, when there is any. */
		onleft: (left: Unpruned[]) => void;
	} = $props();

	let what = $state<PruneKind>('images');
	const pruneLabels: Record<PruneKind, () => string> = {
		images: m.docker_prune_images,
		unusedImages: m.docker_prune_unused_images,
		buildCache: m.docker_prune_build_cache,
		containers: m.docker_prune_containers,
		volumes: m.docker_prune_volumes,
		all: m.docker_prune_all
	};
	// what would go right now. The volumes come by themselves: their files are read first, and nobody
	// who only clears images waits for that. Closing the window ends the reading
	const rest = new OnOpen<Replies['docker/prune']>('/api/docker/prune');
	const volumes = new OnOpen<Replies['docker/prune/volumes']>('/api/docker/prune/volumes');
	$effect(() => {
		if (!open) return;
		void page.data;
		untrack(() => {
			void rest.load();
			void volumes.load();
		});
		return () => {
			rest.stop();
			volumes.stop();
		};
	});
	const impact = $derived<PruneImpact | null>(
		rest.value && { ...rest.value, volumes: volumes.value }
	);
	// the impact text names what disappears right now; unknown when it could not be read
	const pruneImpact = $derived(pruneImpactText(what, impact));
	const stamp = $derived(impact && pruneStamp(what, impact));
	const waiting = $derived.by(() => {
		if (rest.failed || (takesVolumes(what) && volumes.failed))
			return m.docker_prune_impact_unknown();
		return rest.value ? m.docker_prune_reading_volumes() : m.docker_prune_reading();
	});
	/** The end of a clean-up: whole, or with what stayed and why. */
	const ended = (data: Record<string, unknown>) => {
		const { deleted, reclaimedBytes, kept, failed } = data as unknown as Pruned;
		const counts = { deleted, bytes: formatBytes(reclaimedBytes) };
		if (!failed.length)
			return void toast.success(
				m.docker_prune_done(counts),
				kept > 0
					? { description: m.docker_prune_kept({ count: kept }), duration: 12_000 }
					: undefined
			);
		onleft(
			failed.map((f) => ({
				what: f.name ?? (f.kind ? pruneLabels[f.kind]() : ''),
				reason: f.reason
			}))
		);
		toast.warning(m.docker_prune_partly({ ...counts, count: failed.length }));
	};
	/** The volumes this clean-up deletes, by name: a count alone does not tell whose data goes. */
	const pruneVolumes = $derived(takesVolumes(what) ? impact?.volumes : undefined);
</script>

<FormDialog
	bind:open
	danger
	title={m.docker_prune_title()}
	description={pruneImpact ?? waiting}
	disabled={pruneImpact === null || stamp === null}
	action={act('prune')}
	submitLabel={m.docker_prune_submit()}
	refresh="always"
	fields={{ stamp: stamp ?? '' }}
	onsuccess={ended}
>
	{#snippet children(errors: Record<string, string>)}
		<div class="flex min-w-0 flex-col gap-1.5">
			<Label for="docker-prune-what">{m.docker_prune_what()}</Label>
			<input type="hidden" name="what" value={what} />
			<Select.Root type="single" bind:value={() => what, (v) => (what = v)}>
				<Select.Trigger id="docker-prune-what" class="tap w-full">
					{pruneLabels[what]()}
				</Select.Trigger>
				<Select.Content>
					{#each PRUNE_KINDS as k (k)}
						<Select.Item value={k} label={pruneLabels[k]()} />
					{/each}
				</Select.Content>
			</Select.Root>
			{#if errors.what}
				<p class="text-sm text-destructive">{errors.what}</p>
			{/if}
		</div>
		{#if pruneVolumes?.names.length}
			<div class="flex min-w-0 flex-col gap-1.5" data-testid="prune-volumes">
				<p class="text-sm font-medium">{m.docker_prune_volumes_names()}</p>
				<ul class="max-h-40 overflow-y-auto font-mono text-sm">
					{#each pruneVolumes.names as name (name)}
						<li class="wrap-anywhere">{name}</li>
					{/each}
				</ul>
			</div>
		{/if}
		{#if pruneVolumes?.clusters}
			<Muted>{m.docker_prune_volumes_clusters({ count: pruneVolumes.clusters })}</Muted>
		{/if}
		{#if pruneVolumes?.owned}
			<Muted>{m.docker_prune_volumes_owned({ count: pruneVolumes.owned })}</Muted>
		{/if}
	{/snippet}
</FormDialog>
