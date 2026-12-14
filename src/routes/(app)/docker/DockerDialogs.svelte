<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { PRUNE_KINDS, type ActiveDocker, type PruneImpact, type PruneKind } from '#lib/docker.js';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		active = $bindable(null),
		impact = null,
		onjob
	}: {
		active: ActiveDocker;
		impact?: PruneImpact | null;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	type Kind = NonNullable<ActiveDocker>['kind'];
	const shown = (kind: Kind) => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = {
		restart: shown('restart'),
		stop: shown('stop'),
		start: shown('start'),
		remove: shown('remove'),
		pull: shown('pull'),
		removeImage: shown('removeImage'),
		removeVolume: shown('removeVolume'),
		prune: shown('prune'),
		install: shown('install')
	};
	const act = (name: string): string => actionUrl(page.url.search, name);

	let image = $state('');
	let what = $state<PruneKind>('images');
	const pruneLabels: Record<PruneKind, () => string> = {
		images: m.docker_prune_images,
		containers: m.docker_prune_containers,
		volumes: m.docker_prune_volumes
	};
	// the impact text names what disappears right now
	const pruneImpact = $derived(
		what === 'images'
			? m.docker_prune_images_impact({
					count: impact?.images.count ?? 0,
					bytes: formatBytes(impact?.images.bytes ?? 0)
				})
			: what === 'containers'
				? m.docker_prune_containers_impact({
						count: impact?.containers.count ?? 0,
						managed: impact?.containers.managed ?? 0
					})
				: m.docker_prune_volumes_impact({ count: impact?.volumes.count ?? 0 })
	);

	$effect(() => {
		if (active?.kind === 'pull') image = '';
		if (active?.kind === 'prune') what = 'images';
	});
</script>

{#if active?.kind === 'install'}
	<FormDialog
		bind:open={dialogs.install.open}
		title={m.docker_install_confirm_title()}
		description={m.docker_install_confirm_desc()}
		action={act('install')}
		submitLabel={m.docker_install_submit()}
		onsuccess={(data: Record<string, unknown>) => onjob(String(data.jobId), m.docker_job_install())}
	/>
{:else if active?.kind === 'pull'}
	<FormDialog
		bind:open={dialogs.pull.open}
		title={m.docker_pull_title()}
		description={m.docker_pull_desc()}
		action={act('pull')}
		submitLabel={m.docker_pull_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_pull({ image: String(data.image) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-pull-image"
				name="image"
				label={m.docker_field_image()}
				help={m.docker_field_image_help()}
				error={errors.image}
				bind:value={image}
				required
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'restart' || active?.kind === 'start'}
	{@const c = active.container}
	{@const kind = active.kind}
	<FormDialog
		bind:open={dialogs[kind].open}
		title={kind === 'restart'
			? m.docker_restart_title({ name: c.name })
			: m.docker_start_title({ name: c.name })}
		description={kind === 'restart' ? m.docker_restart_desc() : m.docker_start_desc()}
		action={act('container')}
		fields={{ id: c.id, action: kind }}
		submitLabel={kind === 'restart' ? m.docker_restart_submit() : m.docker_start_submit()}
		onsuccess={() =>
			toast.success(
				kind === 'restart'
					? m.docker_restart_done({ name: c.name })
					: m.docker_start_done({ name: c.name })
			)}
	/>
{:else if active?.kind === 'stop'}
	{@const c = active.container}
	<FormDialog
		bind:open={dialogs.stop.open}
		danger
		title={m.docker_stop_title({ name: c.name })}
		description={m.docker_stop_desc()}
		action={act('container')}
		fields={{ id: c.id, action: 'stop' }}
		submitLabel={m.docker_stop_submit()}
		onsuccess={() => toast.success(m.docker_stop_done({ name: c.name }))}
	/>
{:else if active?.kind === 'remove'}
	{@const c = active.container}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.docker_remove_title({ name: c.name })}
		description={m.docker_remove_desc({ image: c.image })}
		action={act('container')}
		fields={{ id: c.id, action: 'remove' }}
		submitLabel={m.docker_remove_submit()}
		onsuccess={() => toast.success(m.docker_remove_done({ name: c.name }))}
	/>
{:else if active?.kind === 'removeImage'}
	{@const i = active.image}
	<FormDialog
		bind:open={dialogs.removeImage.open}
		danger
		title={m.docker_image_remove_title({ name: i.dangling ? i.id : i.name })}
		description={m.docker_image_remove_desc({ size: formatBytes(i.size) })}
		action={act('removeImage')}
		fields={{ id: i.id }}
		submitLabel={m.docker_image_remove_submit()}
		onsuccess={() =>
			toast.success(m.docker_image_remove_done({ name: i.dangling ? i.id : i.name }))}
	/>
{:else if active?.kind === 'removeVolume'}
	{@const v = active.volume}
	<FormDialog
		bind:open={dialogs.removeVolume.open}
		danger
		title={m.docker_volume_remove_title({ name: v.name })}
		description={m.docker_volume_remove_desc()}
		action={act('removeVolume')}
		fields={{ name: v.name }}
		submitLabel={m.docker_volume_remove_submit()}
		onsuccess={() => toast.success(m.docker_volume_remove_done({ name: v.name }))}
	/>
{:else if active?.kind === 'prune'}
	<FormDialog
		bind:open={dialogs.prune.open}
		danger
		title={m.docker_prune_title()}
		description={pruneImpact}
		action={act('prune')}
		submitLabel={m.docker_prune_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toast.success(
				m.docker_prune_done({
					deleted: Number(data.deleted ?? 0),
					bytes: formatBytes(Number(data.reclaimedBytes ?? 0))
				})
			)}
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
		{/snippet}
	</FormDialog>
{/if}
