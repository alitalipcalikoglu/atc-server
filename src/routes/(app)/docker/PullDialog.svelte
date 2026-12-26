<script lang="ts">
	// Brings an image from a registry.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import ImageField from '#lib/components/app/ImageField.svelte';
	import { act } from '#lib/action-url.js';

	let {
		open = $bindable(false),
		onjob
	}: {
		open?: boolean;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	let image = $state('');
</script>

<FormDialog
	bind:open
	title={m.docker_pull_title()}
	description={m.docker_pull_desc()}
	action={act('pull')}
	submitLabel={m.docker_pull_submit()}
	onjob={(id: string, data: Record<string, unknown>) =>
		onjob(id, m.docker_job_pull({ image: String(data.image) }))}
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
