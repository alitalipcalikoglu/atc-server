<script lang="ts">
	// Opens the backup service: where the backups of the other servers lie and the name they come in by.
	import FolderField from '#lib/components/app/FolderField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		open = $bindable(),
		dnsReady,
		onjob
	}: { open: boolean; dnsReady: boolean; onjob: (jobId: string) => void } = $props();

	let folder = $state('/srv');
	let domain = $state('');
	let https = $state(true);
	let dns = $state(true);
</script>

<FormDialog
	bind:open
	title={m.depot_setup_title()}
	description={m.depot_setup_desc()}
	action={act('depotInstall')}
	submitLabel={m.depot_setup_submit()}
	{onjob}
>
	{#snippet children(errors: Record<string, string>)}
		<FolderField
			id="depot-folder"
			name="folder"
			label={m.depot_folder()}
			help={m.depot_folder_help()}
			error={errors.folder}
			value={folder}
			onpick={(p: string) => (folder = p)}
		/>
		<TextField
			id="depot-domain"
			name="domain"
			label={m.depot_domain()}
			help={m.depot_domain_help()}
			error={errors.domain}
			required
			bind:value={domain}
		/>
		<SwitchField
			id="depot-https"
			name="https"
			values={['true', 'false']}
			label={m.depot_https()}
			help={https ? m.depot_https_on() : m.depot_https_off()}
			bind:checked={https}
		/>
		{#if dnsReady}
			<SwitchField
				id="depot-dns"
				name="dns"
				values={['true', 'false']}
				label={m.sites_field_dns()}
				bind:checked={dns}
			/>
		{/if}
	{/snippet}
</FormDialog>
