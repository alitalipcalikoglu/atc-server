<script lang="ts">
	// Connects a repository, or makes a new one in an empty folder.
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import RemoteDiskDialog from '#lib/components/disk/RemoteDiskDialog.svelte';
	import FolderField from '#lib/components/app/FolderField.svelte';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { generatePassword } from '#lib/backups.js';

	let {
		open = $bindable(false)
	}: {
		open?: boolean;
	} = $props();

	let repoName = $state('');
	let path = $state('');
	let password = $state('');
	let diskOpen = $state(false);
	let diskKey = $state(0);
	let diskJob = $state<string | null>(null);
	let diskJobName = $state('');
</script>

<FormDialog
	bind:open
	title={m.backup_connect_title()}
	description={m.backup_connect_desc()}
	action={act('connect')}
	submitLabel={m.backup_connect_submit()}
	onsuccess={(d: Record<string, unknown>) =>
		toast.success(d.existed ? m.backup_connect_existing() : m.backup_connect_created())}
>
	{#snippet children(errors: Record<string, string>)}
		<FolderField
			id="repo-path"
			name="path"
			label={m.backup_field_path()}
			help={m.backup_field_path_help()}
			error={errors.path}
			value={path}
			onpick={(p: string) => (path = p)}
		/>
		<div class="flex min-w-0 flex-wrap items-center gap-3">
			<Muted as="span">{m.backup_disk_missing()}</Muted>
			<Button type="button" variant="secondary" class="tap" onclick={() => (diskOpen = true)}>
				{m.rdisk_add()}
			</Button>
		</div>
		<!-- Server › Disks' own form, nested here; the mount runs as a job -->
		{#key diskKey}
			<RemoteDiskDialog
				bind:open={diskOpen}
				disk={null}
				onstarted={(id: string, name: string) => {
					diskJobName = name;
					diskJob = id;
				}}
			/>
		{/key}
		<JobDialog
			bind:jobId={diskJob}
			title={m.jobkind_remotedisk({ name: diskJobName })}
			onend={(ok: boolean) => {
				if (ok) diskKey += 1;
			}}
		/>
		<TextField
			id="repo-name"
			name="name"
			label={m.backup_field_name()}
			help={m.backup_field_name_help()}
			maxlength={60}
			error={errors.name}
			bind:value={repoName}
		/>
		<TextField
			id="repo-password"
			name="password"
			label={m.backup_field_password()}
			help={m.backup_field_password_help()}
			autocomplete="off"
			error={errors.password}
			bind:value={password}
		/>
		<div class="flex flex-wrap items-center gap-2">
			<Button
				type="button"
				variant="secondary"
				class="tap"
				onclick={() => (password = generatePassword())}
			>
				{m.backup_password_generate()}
			</Button>
			{#if password}
				<CopyButton value={password} label={m.backup_field_password()} />
			{/if}
		</div>
		{#if password}
			<FormError title={m.backup_password_warn_title()} message={m.backup_password_warn()} />
		{:else}
			<Notice tone="warn" title={m.backup_password_none_title()}>
				{m.backup_password_none()}
			</Notice>
		{/if}
	{/snippet}
</FormDialog>
