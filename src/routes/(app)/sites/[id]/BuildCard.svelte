<script lang="ts">
	// Whether a deploy builds the site from its source, and how (site-build.ts).
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { act } from '#lib/action-url.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';
	import type { SiteBuildView } from '#lib/site-build.js';

	let { build, runtimes }: { build: SiteBuildView; runtimes: readonly string[] } = $props();

	let values = $state(untrack(() => ({ ...build })));
	const send = new FormSubmit({ onok: (data) => toastSaved(data, m.sites_build_saved()) });
	// a version the site uses but that was removed from the server still shows in the list
	const versions = $derived([
		{ value: '', label: m.apps_node_system() },
		...[...new Set([...runtimes, values.nodeVersion])]
			.filter((v) => v !== '')
			.map((v) => ({ value: v, label: v }))
	]);
</script>

<SectionCard title={m.sites_build_title()} description={m.sites_build_desc()} layout="stack">
	<form
		method="POST"
		action={act('build')}
		class="flex min-w-0 flex-col gap-4"
		use:enhance={send.enhance}
		data-testid="site-build"
	>
		<FormError message={send.error ?? undefined} />
		<SwitchField
			id="site-build-on"
			name="on"
			values={['1', '0']}
			label={m.sites_build_on()}
			help={m.sites_build_on_help()}
			bind:checked={values.on}
		/>
		{#if values.on}
			<TextareaField
				id="site-build-commands"
				name="commands"
				label={m.sites_build_commands()}
				help={m.sites_build_commands_help()}
				rows={3}
				mono
				error={send.fieldErrors.commands}
				bind:value={values.commands}
			/>
			<div class="grid min-w-0 gap-4 sm:grid-cols-3">
				<TextField
					id="site-build-output"
					name="output"
					label={m.sites_build_output()}
					help={m.sites_build_output_help()}
					error={send.fieldErrors.output}
					bind:value={values.output}
					required
				/>
				<TextField
					id="site-build-root"
					name="rootDir"
					label={m.sites_build_root()}
					help={m.sites_build_root_help()}
					error={send.fieldErrors.rootDir}
					bind:value={values.rootDir}
				/>
				<SelectField
					id="site-build-node"
					name="nodeVersion"
					label={m.apps_field_node()}
					options={versions}
					error={send.fieldErrors.nodeVersion}
					bind:value={values.nodeVersion}
				/>
			</div>
			<TextareaField
				id="site-build-env"
				name="env"
				label={m.sites_build_env()}
				help={m.sites_build_env_help()}
				rows={3}
				mono
				error={send.fieldErrors.env}
				bind:value={values.env}
			/>
		{/if}
		<div>
			<LoadingButton type="submit" variant="secondary" class="tap" loading={send.busy}>
				{m.sites_build_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>
