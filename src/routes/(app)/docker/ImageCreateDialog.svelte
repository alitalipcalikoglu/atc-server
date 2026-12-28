<script lang="ts">
	// A new app from the Dockerfile of a repository. What is not needed for a first start (variables,
	// kept folders, limits) is on the page of the app, which opens next.
	import { goto } from '$app/navigation';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SourceFields from '#lib/components/app/SourceFields.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { sourceValues } from '#lib/apps.js';
	import type { AccountOption } from '#lib/git-accounts.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		open = $bindable(false),
		accounts
	}: { open?: boolean; accounts: readonly AccountOption[] } = $props();

	let source = $state(sourceValues(null));
	let port = $state('3000');

	/** The page of the app; the job of its first deploy is followed there. */
	function show(data: Record<string, unknown>): void {
		const job = typeof data.jobId === 'string' ? `?job=${data.jobId}` : '';
		void goto(href(`/docker/apps/${String(data.name)}${job}`));
	}
</script>

<FormDialog
	bind:open
	title={m.images_create_title()}
	description={m.images_create_desc()}
	action={act('createImage')}
	submitLabel={m.images_create_submit()}
	size="md"
	onsuccess={show}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="image-name"
			name="name"
			label={m.docker_field_stack_name()}
			help={m.docker_field_stack_name_help()}
			error={errors.name}
			required
			autofocus
		/>
		<SourceFields bind:values={source} {accounts} {errors} idPrefix="image" submodules={false} />
		<div class="grid min-w-0 gap-4 sm:grid-cols-2">
			<TextField
				id="image-folder"
				name="folder"
				label={m.images_field_folder()}
				help={m.images_field_folder_help()}
				error={errors.folder}
			/>
			<TextField
				id="image-dockerfile"
				name="dockerfile"
				label={m.images_field_dockerfile()}
				help={m.images_field_dockerfile_help()}
				error={errors.dockerfile}
			/>
		</div>
		<NumberField
			id="image-port"
			name="port"
			label={m.images_field_port()}
			help={m.images_field_port_help()}
			error={errors.port}
			min={1}
			max={65535}
			required
			bind:value={port}
		/>
	{/snippet}
</FormDialog>
