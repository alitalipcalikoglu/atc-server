<script lang="ts">
	// How the image is built and the container started; in force with the next deploy.
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NetworkListField from '#lib/components/app/NetworkListField.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';
	import type { PageData } from './$types';

	let {
		settings,
		networks
	}: { settings: NonNullable<PageData['settings']>; networks: readonly string[] } = $props();

	let values = $state(untrack(() => ({ ...settings, port: String(settings.port) })));
	const send = new FormSubmit({ onok: (data) => toastSaved(data, m.images_settings_saved()) });
</script>

<SectionCard title={m.sites_tab_settings()} description={m.images_settings_desc()} layout="stack">
	<form
		method="POST"
		action={act('settings')}
		class="flex min-w-0 flex-col gap-4"
		use:enhance={send.enhance}
	>
		<FormError message={send.error ?? undefined} />
		<div class="grid min-w-0 gap-4 sm:grid-cols-2">
			<TextField
				id="image-set-folder"
				name="folder"
				label={m.images_field_folder()}
				help={m.images_field_folder_help()}
				error={send.fieldErrors.folder}
				bind:value={values.folder}
			/>
			<TextField
				id="image-set-dockerfile"
				name="dockerfile"
				label={m.images_field_dockerfile()}
				help={m.images_field_dockerfile_help()}
				error={send.fieldErrors.dockerfile}
				bind:value={values.dockerfile}
			/>
			<NumberField
				id="image-set-port"
				name="port"
				label={m.images_field_port()}
				help={m.images_field_port_help()}
				error={send.fieldErrors.port}
				min={1}
				max={65535}
				required
				bind:value={values.port}
			/>
			<NumberField
				id="image-set-memory"
				name="memoryMb"
				label={m.docker_field_memory()}
				help={m.docker_field_memory_help()}
				error={send.fieldErrors.memoryMb}
				suffix="MB"
				min={16}
				max={1_048_576}
				bind:value={values.memoryMb}
			/>
		</div>
		<TextField
			id="image-set-health"
			name="healthPath"
			label={m.images_field_health()}
			help={m.images_field_health_help()}
			error={send.fieldErrors.healthPath}
			bind:value={values.healthPath}
		/>
		<TextareaField
			id="image-set-env"
			name="env"
			label={m.images_field_env()}
			help={m.images_field_env_help()}
			rows={6}
			mono
			error={send.fieldErrors.env}
			bind:value={values.env}
		/>
		<TextareaField
			id="image-set-volumes"
			name="volumes"
			label={m.images_field_volumes()}
			help={m.images_field_volumes_help()}
			rows={3}
			mono
			error={send.fieldErrors.volumes}
			bind:value={values.volumes}
		/>
		{#if networks.length}
			<NetworkListField
				id="image-set-networks"
				{networks}
				error={send.fieldErrors.networks}
				bind:value={values.networks}
			/>
		{:else}
			<!-- the networks could not be read: the ones it has are kept -->
			<input type="hidden" name="networks" value={values.networks.join(',')} />
		{/if}
		<SwitchField
			id="image-set-save"
			name="saveImage"
			label={m.images_field_save_image()}
			help={m.images_field_save_image_help()}
			bind:checked={values.saveImage}
		/>
		<div>
			<LoadingButton type="submit" class="tap" loading={send.busy}>
				{m.action_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>
