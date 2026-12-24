<script lang="ts">
	import { untrack } from 'svelte';
	import ContainerLogs from '#lib/components/docker/ContainerLogs.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { toast } from '#lib/toast.js';
	import { fetchStackCompose } from '#lib/docker.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import {
		PRUNE_KINDS,
		RESTART_POLICIES,
		stackSites,
		type ActiveDocker,
		type PruneImpact,
		type PruneKind,
		type RestartPolicy,
		type StackVerb
	} from '#lib/docker.js';
	import SiteCreateDialog from '#lib/components/app/SiteCreateDialog.svelte';
	import SitesDownNotice from '#lib/components/app/SitesDownNotice.svelte';
	import { restartLabels } from '#lib/docker-labels.js';
	import { formatBytes } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import SearchIcon from '@lucide/svelte/icons/search';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import ImageField from '#lib/components/app/ImageField.svelte';
	import VolumePickerDialog from '#lib/components/app/VolumePickerDialog.svelte';
	import ImageInfoPanel from '#lib/components/app/ImageInfoPanel.svelte';
	import {
		fetchImageInfo,
		suggested,
		type ImageInfoResult,
		type ImageSuggestion
	} from '#lib/docker-image.js';
	import FieldGroup from '#lib/components/app/FieldGroup.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import NetworkListField from '#lib/components/app/NetworkListField.svelte';
	import CodeEditor from '#lib/components/app/CodeEditor.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { dialogsOf } from '#lib/dialogs.js';

	let {
		active = $bindable(null),
		impact = null,
		networks = ['atc'],
		dnsReady = false,
		onjob
	}: {
		active: ActiveDocker;
		impact?: PruneImpact | null;
		/** Network names for the create/edit dialogs. */
		networks?: readonly string[];
		/** A DNS provider is connected: a new site can point its domains here. */
		dnsReady?: boolean;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	let image = $state('');
	let volumePickerOpen = $state(false);
	const appendVolume = (line: string) => {
		const cur = newVolumes.trimEnd();
		newVolumes = cur ? `${cur}\n${line}` : line;
	};
	let newName = $state('');
	let newImage = $state('');
	let newPorts = $state('');
	let newEnv = $state('');
	let newVolumes = $state('');
	let newCommand = $state('');
	let info = $state<ImageInfoResult | null>(null);
	let infoLoading = $state(false);
	const noSuggestion: ImageSuggestion = { name: '', ports: '', volumes: '' };
	let lastSuggestion = noSuggestion;
	const creating = $derived(active?.kind === 'create');
	/** Takes the picked image and, for a new container, suggests its name, ports and volumes. An edited
	 * container keeps its own settings. */
	async function pickImage(ref: string): Promise<void> {
		newImage = ref;
		info = null;
		infoLoading = true;
		const result = await fetchImageInfo(ref);
		// another image was picked, or the dialog was closed, in the meantime
		if (newImage !== ref || !infoLoading) return;
		infoLoading = false;
		info = result;
		if (!creating) return;
		const next = result.ok ? result.info.suggestion : noSuggestion;
		newName = suggested(newName, lastSuggestion.name, next.name);
		newPorts = suggested(newPorts, lastSuggestion.ports, next.ports);
		newVolumes = suggested(newVolumes, lastSuggestion.volumes, next.volumes);
		lastSuggestion = next;
	}
	let newRestart = $state<RestartPolicy>('unless-stopped');
	let newNetworks = $state<string[]>(['atc']);
	let newMemory = $state('');
	let newCpus = $state('');
	let newStackName = $state('');
	let newCompose = $state('');
	let composeLoaded = $state(false);
	let what = $state<PruneKind>('images');
	const restartOptions = RESTART_POLICIES.map((p) => ({ value: p, label: restartLabels[p]() }));
	const verbTitles: Record<StackVerb, (o: { name: string }) => string> = {
		up: m.docker_stack_up_title,
		down: m.docker_stack_down_title,
		update: m.docker_update_title,
		restart: m.docker_stack_restart_title
	};
	const verbSubmits: Record<StackVerb, () => string> = {
		up: m.docker_stack_up_submit,
		down: m.docker_stack_down_submit,
		update: m.docker_update_submit,
		restart: m.docker_stack_restart_submit
	};
	const pruneLabels: Record<PruneKind, () => string> = {
		images: m.docker_prune_images,
		unusedImages: m.docker_prune_unused_images,
		buildCache: m.docker_prune_build_cache,
		containers: m.docker_prune_containers,
		volumes: m.docker_prune_volumes,
		all: m.docker_prune_all
	};
	// the impact text names what disappears right now
	const pruneImpact = $derived(
		what === 'images'
			? m.docker_prune_images_impact({
					count: impact?.images.count ?? 0,
					bytes: formatBytes(impact?.images.bytes ?? 0)
				})
			: what === 'unusedImages'
				? m.docker_prune_unused_images_impact({
						count: impact?.unusedImages.count ?? 0,
						bytes: formatBytes(impact?.unusedImages.bytes ?? 0)
					})
				: what === 'buildCache'
					? m.docker_prune_build_cache_impact({
							bytes: formatBytes(impact?.buildCache.bytes ?? 0)
						})
					: what === 'containers'
						? m.docker_prune_containers_impact({
								count: impact?.containers.count ?? 0
							})
						: what === 'volumes'
							? m.docker_prune_volumes_impact({ count: impact?.volumes.count ?? 0 })
							: m.docker_prune_all_impact({
									containers: impact?.containers.count ?? 0,
									images: impact?.images.count ?? 0,
									bytes: formatBytes(impact?.images.bytes ?? 0),
									cache: formatBytes(impact?.buildCache.bytes ?? 0),
									volumes: impact?.volumes.count ?? 0
								})
	);

	// the form starts over when a dialog opens, never when the page data reloads under it
	// (a live refresh while the dialog is open would otherwise wipe what was typed)
	$effect(() => {
		const opened = active;
		untrack(() => {
			info = null;
			infoLoading = false;
			lastSuggestion = noSuggestion;
			if (opened?.kind === 'pull') {
				image = '';
			}
			if (opened?.kind === 'create') {
				newName = '';
				newImage = '';
				newPorts = '';
				newEnv = '';
				newVolumes = '';
				newCommand = '';
				newRestart = 'unless-stopped';
				newNetworks = networks.includes('atc') ? ['atc'] : networks.slice(0, 1);
				newMemory = '';
				newCpus = '';
			}
			if (opened?.kind === 'edit') {
				newImage = opened.form.image;
				newPorts = opened.form.ports;
				newEnv = opened.form.env;
				newVolumes = opened.form.volumes;
				newCommand = opened.form.command;
				newRestart = opened.form.restartPolicy;
				newNetworks = opened.form.networks;
				newMemory = opened.form.memoryMb;
				newCpus = opened.form.cpus;
			}
			if (opened?.kind === 'createVolume' || opened?.kind === 'createNetwork') newName = '';
			if (opened?.kind === 'createStack') {
				newStackName = '';
				newCompose = '';
			}
			if (opened?.kind === 'editStack') {
				// the text is not in the page data: fetched for the opened stack
				const name = opened.stack.name;
				newCompose = '';
				composeLoaded = false;
				void fetchStackCompose(name).then((text) => {
					if (opened?.kind !== 'editStack' || opened.stack.name !== name) return;
					if (text === null) toast.error(m.docker_stack_compose_unreadable());
					newCompose = text ?? '';
					composeLoaded = true;
				});
			}
			if (opened?.kind === 'prune') what = 'images';
		});
	});
</script>

{#snippet containerFields(errors: Record<string, string>)}
	<ImageField
		id="docker-create-image"
		help={m.docker_field_image_pick_help()}
		error={errors.image}
		value={newImage}
		onpick={(ref: string) => void pickImage(ref)}
	/>
	{#if infoLoading || info}
		<ImageInfoPanel loading={infoLoading} result={info} commandSet={newCommand.trim() !== ''} />
	{/if}
	<TextareaField
		id="docker-create-ports"
		name="ports"
		label={m.docker_field_ports()}
		help={m.docker_field_ports_help()}
		error={errors.ports}
		mono
		bind:value={newPorts}
	/>
	<TextareaField
		id="docker-create-env"
		name="env"
		label={m.docker_field_env()}
		help={m.docker_field_env_help()}
		error={errors.env}
		mono
		bind:value={newEnv}
	/>
	<TextareaField
		id="docker-create-volumes"
		name="volumes"
		label={m.docker_field_volumes()}
		help={m.docker_field_volumes_help()}
		error={errors.volumes}
		mono
		bind:value={newVolumes}
	>
		{#snippet action()}
			<HeaderIconButton
				label={m.docker_volume_pick()}
				icon={SearchIcon}
				onclick={() => (volumePickerOpen = true)}
				testid="docker-volume-pick"
			/>
		{/snippet}
	</TextareaField>
	<TextareaField
		id="docker-create-command"
		name="command"
		label={m.docker_field_command()}
		help={m.docker_field_command_help()}
		error={errors.command}
		mono
		bind:value={newCommand}
	/>
	<SelectField
		id="docker-create-restart"
		name="restartPolicy"
		label={m.docker_field_restart()}
		help={m.docker_field_restart_help()}
		options={restartOptions}
		bind:value={newRestart}
	/>
	<NetworkListField
		id="docker-create-network"
		{networks}
		error={errors.networks}
		bind:value={newNetworks}
	/>
	<FieldGroup id="docker-create-limits" title={m.docker_limits_title()}>
		<NumberField
			id="docker-create-memory"
			name="memoryMb"
			label={m.docker_field_memory()}
			help={m.docker_field_memory_help()}
			error={errors.memoryMb}
			suffix="MB"
			min={16}
			max={99_999_999}
			bind:value={newMemory}
		/>
		<NumberField
			id="docker-create-cpus"
			name="cpus"
			label={m.docker_field_cpus()}
			help={m.docker_field_cpus_help()}
			error={errors.cpus}
			suffix={m.docker_field_cpus_unit()}
			min={0.1}
			max={1024}
			step={0.1}
			bind:value={newCpus}
		/>
	</FieldGroup>
{/snippet}

{#if active?.kind === 'create'}
	<FormDialog
		bind:open={dialogs.create.open}
		title={m.docker_create_title()}
		description={m.docker_create_desc()}
		action={act('create')}
		submitLabel={m.docker_create_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_create({ name: String(data.name) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-create-name"
				name="name"
				label={m.docker_field_name()}
				help={m.docker_field_name_help()}
				error={errors.name}
				bind:value={newName}
				required
			/>
			{@render containerFields(errors)}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'edit'}
	{@const c = active.container}
	<FormDialog
		bind:open={dialogs.edit.open}
		title={m.docker_edit_title({ name: c.name })}
		description={m.docker_edit_desc()}
		action={act('edit')}
		fields={{ id: c.id }}
		submitLabel={m.docker_edit_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_edit({ name: c.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			{@render containerFields(errors)}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'addRegistry'}
	<FormDialog
		bind:open={dialogs.addRegistry.open}
		title={m.docker_registry_add_title()}
		description={m.docker_registry_add_desc()}
		action={act('addRegistry')}
		submitLabel={m.docker_registry_add_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toast.success(m.docker_registry_add_done({ host: String(data.host) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="registry-host"
				name="host"
				label={m.docker_registry_field_host()}
				help={m.docker_registry_host_help()}
				error={errors.host}
				value="docker.io"
				required
			/>
			<TextField
				id="registry-user"
				name="user"
				label={m.docker_registry_field_user()}
				error={errors.user}
				required
			/>
			<SecretField
				id="registry-password"
				name="password"
				label={m.docker_registry_field_password()}
				help={m.docker_registry_password_help()}
				error={errors.password}
				isSet={false}
				required
			/>
		{/snippet}
	</FormDialog>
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
				bind:value={newName}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'createNetwork'}
	<FormDialog
		bind:open={dialogs.createNetwork.open}
		title={m.docker_network_create_title()}
		description={m.docker_network_create_desc()}
		action={act('createNetwork')}
		submitLabel={m.docker_network_create_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toast.success(m.docker_network_create_done({ name: String(data.name) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-network-name"
				name="name"
				label={m.docker_field_network_name()}
				help={m.docker_field_name_help()}
				error={errors.name}
				bind:value={newName}
				required
				autofocus
			/>
			<div class="flex items-start gap-3">
				<Checkbox id="docker-network-internal" name="internal" value="1" class="mt-0.5" />
				<div class="min-w-0">
					<Label for="docker-network-internal">{m.docker_field_network_internal()}</Label>
					<Muted>{m.docker_field_network_internal_help()}</Muted>
				</div>
			</div>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'editNetwork'}
	{@const n = active.network}
	<FormDialog
		bind:open={dialogs.editNetwork.open}
		title={m.docker_network_edit_title({ name: n.name })}
		description={m.docker_network_edit_desc()}
		action={act('editNetwork')}
		fields={{ name: n.name }}
		submitLabel={m.docker_network_edit_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toast.success(
				m.docker_network_edit_done({ name: typeof d.name === 'string' ? d.name : n.name })
			)}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-network-newname"
				name="newName"
				label={m.docker_field_network_name()}
				help={m.docker_field_network_rename_help()}
				error={errors.newName}
				value={n.name}
				required
			/>
			<div class="flex items-start gap-3">
				<Checkbox
					id="docker-network-internal-edit"
					name="internal"
					value="1"
					class="mt-0.5"
					checked={n.internal}
				/>
				<div class="min-w-0">
					<Label for="docker-network-internal-edit">{m.docker_field_network_internal()}</Label>
					<Muted>{m.docker_field_network_internal_help()}</Muted>
				</div>
			</div>
		{/snippet}
	</FormDialog>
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
	<FormDialog
		bind:open={dialogs.createStack.open}
		title={m.docker_stack_create_title()}
		description={m.docker_stack_create_desc()}
		action={act('createStack')}
		submitLabel={m.docker_stack_create_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_stack({ name: String(data.name) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-stack-name"
				name="name"
				label={m.docker_field_stack_name()}
				help={m.docker_field_stack_name_help()}
				error={errors.name}
				bind:value={newStackName}
				required
				autofocus
			/>
			<CodeEditor
				id="docker-stack-compose"
				name="compose"
				language="yaml"
				rows={14}
				label={m.docker_field_compose()}
				help={m.docker_field_compose_help()}
				error={errors.compose}
				bind:value={newCompose}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'editStack'}
	{@const st = active.stack}
	<FormDialog
		bind:open={dialogs.editStack.open}
		title={m.docker_stack_edit_title({ name: st.name })}
		description={m.docker_stack_edit_desc()}
		action={act('updateStack')}
		fields={{ name: st.name }}
		submitLabel={m.docker_stack_edit_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_stack({ name: st.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<CodeEditor
				id="docker-stack-compose-edit"
				name="compose"
				language="yaml"
				rows={16}
				label={m.docker_field_compose()}
				help={composeLoaded ? m.docker_field_compose_help() : m.docker_stack_compose_loading()}
				error={errors.compose}
				bind:value={newCompose}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'stackVerb'}
	{@const st = active.stack}
	{@const verb = active.verb}
	<FormDialog
		bind:open={dialogs.stackVerb.open}
		danger={verb === 'down'}
		title={verbTitles[verb]({ name: st.name })}
		description={verb === 'down'
			? m.docker_stack_down_desc({ count: st.containers.length })
			: verb === 'update'
				? m.docker_stack_update_desc()
				: m.docker_stack_verb_desc({ services: st.services.join(', ') })}
		action={act('stackVerb')}
		fields={{ name: st.name, verb }}
		submitLabel={verbSubmits[verb]()}
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_stack({ name: st.name }))}
	>
		{#if verb === 'down'}<SitesDownNotice sites={stackSites(st)} />{/if}
	</FormDialog>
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
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_stack({ name: st.name }))}
	>
		<SitesDownNotice sites={stackSites(st)} />
		<div class="flex items-start gap-3">
			<Checkbox id="docker-stack-volumes" name="removeVolumes" value="1" class="mt-0.5" />
			<div class="min-w-0">
				<Label for="docker-stack-volumes">{m.docker_stack_delete_volumes()}</Label>
				<Muted>{m.docker_stack_delete_volumes_help()}</Muted>
			</div>
		</div>
		<div class="flex items-start gap-3">
			<Checkbox id="docker-stack-forget" name="forget" value="1" class="mt-0.5" />
			<div class="min-w-0">
				<Label for="docker-stack-forget">{m.docker_stack_delete_forget()}</Label>
				<Muted>{m.docker_stack_delete_forget_help()}</Muted>
			</div>
		</div>
	</FormDialog>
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
			<ImageField
				id="docker-pull-image"
				help={m.docker_field_image_pull_help()}
				error={errors.image}
				value={image}
				onpick={(ref: string) => (image = ref)}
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
		onsuccess={(data: Record<string, unknown>) =>
			onjob(String(data.jobId), m.docker_job_edit({ name: c.name }))}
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
				}),
				Number(data.kept ?? 0) > 0
					? { description: m.docker_prune_kept({ count: Number(data.kept) }), duration: 12_000 }
					: undefined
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

{#if active?.kind === 'create' || active?.kind === 'edit'}
	<VolumePickerDialog bind:open={volumePickerOpen} onpick={appendVolume} />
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
