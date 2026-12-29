<script lang="ts">
	// The dialogs of the Docker page: the ones that only ask are here, one with fields is a component
	// of its own, whose fields start with it.
	import ContainerLogs from '#lib/components/docker/ContainerLogs.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import ForgetField from '#lib/components/app/ForgetField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import SiteCreateDialog from '#lib/components/app/SiteCreateDialog.svelte';
	import SitesDownNotice from '#lib/components/app/SitesDownNotice.svelte';
	import StackDataNotice from '#lib/components/app/StackDataNotice.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import { stackSites, type ActiveDocker, type PruneImpact, type Unpruned } from '#lib/docker.js';
	import { formatBytes } from '#lib/format.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import ContainerFormDialog from './ContainerFormDialog.svelte';
	import ImageCreateDialog from './ImageCreateDialog.svelte';
	import type { AccountOption } from '#lib/git-accounts.js';
	import NetworkFormDialog from './NetworkFormDialog.svelte';
	import PruneDialog from './PruneDialog.svelte';
	import PruneLeft from './PruneLeft.svelte';
	import PullDialog from './PullDialog.svelte';
	import RegistryAddDialog from './RegistryAddDialog.svelte';
	import StackFormDialog from './StackFormDialog.svelte';
	import StackVerbDialog from './StackVerbDialog.svelte';

	let {
		active = $bindable(null),
		impact = null,
		networks = ['atc'],
		dnsReady = false,
		accounts = [],
		onjob
	}: {
		active: ActiveDocker;
		impact?: PruneImpact | null;
		/** Network names for the create/edit dialogs. */
		networks?: readonly string[];
		/** A DNS provider is connected: a new site can point its domains here. */
		dnsReady?: boolean;
		/** Accounts a repository can be picked from. */
		accounts?: readonly AccountOption[];
		onjob: (jobId: string, title: string) => void;
	} = $props();

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	/** Asked anew for each stack: a tick left from the last one would delete the data of this one. */
	let removeData = $state(false);
	$effect(() => {
		if (active?.kind === 'deleteStack') removeData = false;
	});
	/** What the last clean-up left; its own window is gone by the time this is read. */
	let unpruned = $state<Unpruned[]>([]);
</script>

<PruneLeft bind:left={unpruned} />

{#if active?.kind === 'create'}
	<ContainerFormDialog bind:open={dialogs.create.open} {networks} {onjob} />
{:else if active?.kind === 'edit'}
	<ContainerFormDialog bind:open={dialogs.edit.open} of={active} {networks} {onjob} />
{:else if active?.kind === 'addRegistry'}
	<RegistryAddDialog bind:open={dialogs.addRegistry.open} />
{:else if active?.kind === 'removeRegistry'}
	{@const r = active.registry}
	<FormDialog
		bind:open={dialogs.removeRegistry.open}
		danger
		title={m.docker_registry_remove_title({ host: r.host })}
		description={m.docker_registry_remove_desc()}
		action={act('removeRegistry')}
		fields={{ host: r.host }}
		submitLabel={m.docker_registry_remove_submit()}
		onsuccess={() => toast.success(m.docker_registry_remove_done({ host: r.host }))}
	/>
{:else if active?.kind === 'createVolume'}
	<FormDialog
		bind:open={dialogs.createVolume.open}
		title={m.docker_volume_create_title()}
		description={m.docker_volume_create_desc()}
		action={act('createVolume')}
		submitLabel={m.docker_volume_create_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toast.success(m.docker_volume_create_done({ name: String(data.name) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-volume-name"
				name="name"
				label={m.docker_field_volume_name()}
				help={m.docker_field_name_help()}
				error={errors.name}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'createNetwork'}
	<NetworkFormDialog bind:open={dialogs.createNetwork.open} />
{:else if active?.kind === 'editNetwork'}
	<NetworkFormDialog bind:open={dialogs.editNetwork.open} of={active.network} />
{:else if active?.kind === 'removeNetwork'}
	{@const n = active.network}
	<FormDialog
		bind:open={dialogs.removeNetwork.open}
		danger
		title={m.docker_network_remove_title({ name: n.name })}
		description={m.docker_network_remove_desc({ subnet: n.subnet ?? m.docker_value_none() })}
		action={act('removeNetwork')}
		fields={{ name: n.name }}
		submitLabel={m.docker_network_remove_submit()}
		onsuccess={() => toast.success(m.docker_network_remove_done({ name: n.name }))}
	/>
{:else if active?.kind === 'createStack'}
	<StackFormDialog bind:open={dialogs.createStack.open} {onjob} />
{:else if active?.kind === 'createImage'}
	<ImageCreateDialog bind:open={dialogs.createImage.open} {accounts} />
{:else if active?.kind === 'editStack'}
	<StackFormDialog bind:open={dialogs.editStack.open} of={active.stack} {onjob} />
{:else if active?.kind === 'stackVerb'}
	<StackVerbDialog
		bind:open={dialogs.stackVerb.open}
		stack={active.stack}
		verb={active.verb}
		{onjob}
	/>
{:else if active?.kind === 'deleteStack'}
	{@const st = active.stack}
	<FormDialog
		bind:open={dialogs.deleteStack.open}
		danger
		title={m.docker_stack_delete_title({ name: st.name })}
		description={m.docker_stack_delete_desc({ count: st.containers.length })}
		action={act('deleteStack')}
		fields={{ name: st.name }}
		submitLabel={m.docker_stack_delete_submit()}
		onjob={(id: string) => onjob(id, m.docker_job_stack({ name: st.name }))}
	>
		<SitesDownNotice sites={stackSites(st)} />
		<StackDataNotice stack={st.name} removed={removeData} />
		<CheckboxField
			id="docker-stack-volumes"
			name="removeVolumes"
			bind:checked={removeData}
			label={m.docker_stack_delete_volumes()}
			help={m.docker_stack_delete_volumes_help()}
		/>
		<ForgetField
			id="docker-stack-forget"
			label={m.docker_stack_delete_forget()}
			help={m.docker_stack_delete_forget_help()}
		/>
	</FormDialog>
{:else if active?.kind === 'pull'}
	<PullDialog bind:open={dialogs.pull.open} {onjob} />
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
	>
		<SitesDownNotice sites={c.sites} />
	</FormDialog>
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
	>
		<SitesDownNotice sites={c.sites} />
	</FormDialog>
{:else if active?.kind === 'addSite'}
	<SiteCreateDialog
		bind:open={dialogs.addSite.open}
		action="createSite"
		targets={active.targets}
		containerOnly
		{dnsReady}
	/>
{:else if active?.kind === 'update'}
	{@const c = active.container}
	<FormDialog
		bind:open={dialogs.update.open}
		title={m.docker_update_title({ name: c.name })}
		description={m.docker_update_desc({ image: c.image })}
		action={act('update')}
		fields={{ id: c.id }}
		submitLabel={m.docker_update_submit()}
		onjob={(id: string) => onjob(id, m.docker_job_edit({ name: c.name }))}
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
	<PruneDialog
		bind:open={dialogs.prune.open}
		{impact}
		onleft={(items: Unpruned[]) => (unpruned = items)}
	/>
{/if}

{#if active?.kind === 'logs'}
	{@const c = active.container}
	<ViewDialog
		bind:open={() => true, (v) => !v && (active = null)}
		title={m.docker_logs_dialog_title({ name: c.name })}
		size="lg"
		testid="container-logs-dialog"
	>
		<div class="flex min-w-0 flex-col gap-section">
			<ContainerLogs id={c.id} name={c.name} />
		</div>
	</ViewDialog>
{/if}
