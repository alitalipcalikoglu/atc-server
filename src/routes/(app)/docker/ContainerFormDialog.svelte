<script lang="ts">
	// A container: made new, or made again with other settings.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import SearchIcon from '@lucide/svelte/icons/search';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import ImageField from '#lib/components/app/ImageField.svelte';
	import VolumePickerDialog from '#lib/components/app/VolumePickerDialog.svelte';
	import ImageInfoPanel from '#lib/components/app/ImageInfoPanel.svelte';
	import FieldGroup from '#lib/components/app/FieldGroup.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import NetworkListField from '#lib/components/app/NetworkListField.svelte';
	import { untrack } from 'svelte';
	import { act } from '#lib/action-url.js';
	import {
		RESTART_POLICIES,
		type RestartPolicy,
		type ContainerSummary,
		type ContainerForm
	} from '#lib/docker.js';
	import { restartLabels } from '#lib/docker-labels.js';
	import { fetchImageInfo } from '#lib/docker-requests.js';
	import { suggested, type ImageInfoResult, type ImageSuggestion } from '#lib/docker-image.js';

	let {
		open = $bindable(false),
		of = null,
		networks = ['atc'],
		onjob
	}: {
		open?: boolean;
		/** The container that is edited, with its settings; null for a new one. */
		of?: { container: ContainerSummary; form: ContainerForm } | null;
		networks?: readonly string[];
		onjob: (jobId: string, title: string) => void;
	} = $props();

	// one dialog is one component: what is typed starts with it and ends with it
	const was = untrack(() => of?.form);
	let name = $state('');
	let image = $state(was?.image ?? '');
	let ports = $state(was?.ports ?? '');
	let env = $state(was?.env ?? '');
	let volumes = $state(was?.volumes ?? '');
	let command = $state(was?.command ?? '');
	let restart = $state<RestartPolicy>(was?.restartPolicy ?? 'unless-stopped');
	let joined = $state<string[]>(
		untrack(() => was?.networks ?? (networks.includes('atc') ? ['atc'] : networks.slice(0, 1)))
	);
	let memory = $state(was?.memoryMb ?? '');
	let cpus = $state(was?.cpus ?? '');
	let info = $state<ImageInfoResult | null>(null);
	let infoLoading = $state(false);
	let volumePickerOpen = $state(false);
	const restartOptions = RESTART_POLICIES.map((p) => ({ value: p, label: restartLabels[p]() }));

	const appendVolume = (line: string) => {
		const cur = volumes.trimEnd();
		volumes = cur ? `${cur}\n${line}` : line;
	};

	const noSuggestion: ImageSuggestion = { name: '', ports: '', volumes: '' };
	let lastSuggestion = noSuggestion;

	/** Takes the picked image and, for a new container, suggests its name, ports and volumes. An edited
	 * container keeps its own settings. */
	async function pickImage(ref: string): Promise<void> {
		image = ref;
		info = null;
		infoLoading = true;
		const result = await fetchImageInfo(ref);
		// another image was picked, in the meantime
		if (image !== ref) return;
		infoLoading = false;
		info = result;
		if (of) return;
		const next = result.ok ? result.info.suggestion : noSuggestion;
		name = suggested(name, lastSuggestion.name, next.name);
		ports = suggested(ports, lastSuggestion.ports, next.ports);
		volumes = suggested(volumes, lastSuggestion.volumes, next.volumes);
		lastSuggestion = next;
	}
</script>

{#snippet containerFields(errors: Record<string, string>)}
	<ImageField
		id="docker-create-image"
		help={m.docker_field_image_pick_help()}
		error={errors.image}
		value={image}
		onpick={(ref: string) => void pickImage(ref)}
	/>
	{#if infoLoading || info}
		<ImageInfoPanel loading={infoLoading} result={info} commandSet={command.trim() !== ''} />
	{/if}
	<TextareaField
		id="docker-create-ports"
		name="ports"
		label={m.docker_field_ports()}
		help={m.docker_field_ports_help()}
		error={errors.ports}
		mono
		bind:value={ports}
	/>
	<TextareaField
		id="docker-create-env"
		name="env"
		label={m.docker_field_env()}
		help={m.docker_field_env_help()}
		error={errors.env}
		mono
		bind:value={env}
	/>
	<TextareaField
		id="docker-create-volumes"
		name="volumes"
		label={m.docker_field_volumes()}
		help={m.docker_field_volumes_help()}
		error={errors.volumes}
		mono
		bind:value={volumes}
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
		bind:value={command}
	/>
	<SelectField
		id="docker-create-restart"
		name="restartPolicy"
		label={m.docker_field_restart()}
		help={m.docker_field_restart_help()}
		options={restartOptions}
		bind:value={restart}
	/>
	<NetworkListField
		id="docker-create-network"
		{networks}
		error={errors.networks}
		bind:value={joined}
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
			bind:value={memory}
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
			bind:value={cpus}
		/>
	</FieldGroup>
{/snippet}

{#if of}
	<FormDialog
		bind:open
		title={m.docker_edit_title({ name: of.container.name })}
		description={m.docker_edit_desc()}
		action={act('edit')}
		fields={{ id: of.container.id }}
		submitLabel={m.docker_edit_submit()}
		onjob={(id: string) => onjob(id, m.docker_job_edit({ name: of.container.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			{@render containerFields(errors)}
		{/snippet}
	</FormDialog>
{:else}
	<FormDialog
		bind:open
		title={m.docker_create_title()}
		description={m.docker_create_desc()}
		action={act('create')}
		submitLabel={m.docker_create_submit()}
		onjob={(id: string, data: Record<string, unknown>) =>
			onjob(id, m.docker_job_create({ name: String(data.name) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-create-name"
				name="name"
				label={m.docker_field_name()}
				help={m.docker_field_name_help()}
				error={errors.name}
				bind:value={name}
				required
			/>
			{@render containerFields(errors)}
		{/snippet}
	</FormDialog>
{/if}
<VolumePickerDialog bind:open={volumePickerOpen} onpick={appendVolume} />
