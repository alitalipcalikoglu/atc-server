<script lang="ts">
	// A network: made new, or made again under another name or setting.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import { type NetworkSummary } from '#lib/docker.js';

	let {
		open = $bindable(false),
		of = null
	}: {
		open?: boolean;
		/** The network that is edited; null for a new one. */
		of?: NetworkSummary | null;
	} = $props();
</script>

{#if of}
	<FormDialog
		bind:open
		title={m.docker_network_edit_title({ name: of.name })}
		description={m.docker_network_edit_desc()}
		action={act('editNetwork')}
		fields={{ name: of.name }}
		submitLabel={m.docker_network_edit_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toast.success(
				m.docker_network_edit_done({ name: typeof d.name === 'string' ? d.name : of.name })
			)}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="docker-network-newname"
				name="newName"
				label={m.docker_field_network_name()}
				help={m.docker_field_network_rename_help()}
				error={errors.newName}
				value={of.name}
				required
			/>
			<CheckboxField
				id="docker-network-internal-edit"
				name="internal"
				label={m.docker_field_network_internal()}
				help={m.docker_field_network_internal_help()}
				checked={of.internal}
			/>
		{/snippet}
	</FormDialog>
{:else}
	<FormDialog
		bind:open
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
				required
				autofocus
			/>
			<CheckboxField
				id="docker-network-internal"
				name="internal"
				label={m.docker_field_network_internal()}
				help={m.docker_field_network_internal_help()}
			/>
		{/snippet}
	</FormDialog>
{/if}
