<script lang="ts">
	// A stack: its compose file, written new or changed.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import CodeEditor from '#lib/components/app/CodeEditor.svelte';
	import { toast } from '#lib/toast.js';
	import { fetchStackCompose } from '#lib/docker-requests.js';
	import { act } from '#lib/action-url.js';
	import { type StackSummary } from '#lib/docker.js';
	import { onMount } from 'svelte';

	let {
		open = $bindable(false),
		of = null,
		onjob
	}: {
		open?: boolean;
		/** The stack that is edited; null for a new one. */
		of?: StackSummary | null;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	let compose = $state('');
	let loaded = $state(false);

	// the text is not in the page data: fetched for the stack that is edited
	onMount(async () => {
		if (!of) return;
		const text = await fetchStackCompose(of.name);
		if (text === null) toast.error(m.docker_stack_compose_unreadable());
		compose = text ?? '';
		loaded = true;
	});
</script>

{#if of}
	<FormDialog
		bind:open
		title={m.docker_stack_edit_title({ name: of.name })}
		description={m.docker_stack_edit_desc()}
		action={act('updateStack')}
		fields={{ name: of.name }}
		submitLabel={m.docker_stack_edit_submit()}
		onjob={(id: string) => onjob(id, m.docker_job_stack({ name: of.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<CodeEditor
				id="docker-stack-compose-edit"
				name="compose"
				language="yaml"
				rows={16}
				label={m.docker_field_compose()}
				help={loaded ? m.docker_field_compose_help() : m.docker_stack_compose_loading()}
				error={errors.compose}
				bind:value={compose}
			/>
		{/snippet}
	</FormDialog>
{:else}
	<FormDialog
		bind:open
		title={m.docker_stack_create_title()}
		description={m.docker_stack_create_desc()}
		action={act('createStack')}
		submitLabel={m.docker_stack_create_submit()}
		onjob={(id: string, data: Record<string, unknown>) =>
			onjob(id, m.docker_job_stack({ name: String(data.name) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-stack-name"
				name="name"
				label={m.docker_field_stack_name()}
				help={m.docker_field_stack_name_help()}
				error={errors.name}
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
				bind:value={compose}
			/>
		{/snippet}
	</FormDialog>
{/if}
