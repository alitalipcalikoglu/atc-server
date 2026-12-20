<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import FileCogIcon from '@lucide/svelte/icons/file-cog';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import { Button } from '#lib/components/ui/button/index.js';
	import FileManager from '#lib/components/files/FileManager.svelte';
	import FileEditorDialog from '#lib/components/files/FileEditorDialog.svelte';
	import { invalidate } from '$app/navigation';
	import { REFRESH } from '#lib/refresh.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ConfigFile, FileListData } from '#lib/server/files-view.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let {
		appId,
		appUser,
		files,
		configFiles,
		hasRelease
	}: {
		appId: string;
		/** The app's own account: a terminal opened here runs as it. */
		appUser: string;
		files: FileListData;
		/** package.json, .env and the ecosystem file of the current release, when present. */
		configFiles: ConfigFile[];
		hasRelease: boolean;
	} = $props();

	const base = $derived(`/apps/${appId}?tab=files`);
	let editing = $state<string | null>(null);
</script>

{#snippet nameCell(f: ConfigFile)}
	<span class="flex min-w-0 flex-wrap items-center gap-2">
		<span class="font-mono">{f.name}</span>
		{#if f.shared}
			<StatusBadge tone="info" text={m.apps_config_files_shared()} />
		{/if}
	</span>
{/snippet}

<SectionCard
	title={m.apps_config_files_title()}
	description={m.apps_config_files_desc()}
	data-testid="app-config-files"
>
	{#snippet tools()}
		<RefreshButton scope="app" />
	{/snippet}
	<RecordTable
		label={m.apps_config_files_title()}
		items={configFiles}
		empty={{
			icon: FileCogIcon,
			title: hasRelease ? m.apps_config_files_none() : m.apps_config_files_no_release(),
			description: m.apps_config_files_empty_desc()
		}}
		rowKey={(f: ConfigFile) => f.path}
		row={(f: ConfigFile) => ({ 'data-config-file': f.name })}
		columns={[
			{ label: m.files_col_name(), main: true, cell: nameCell },
			{
				label: m.files_col_size(),
				hideBelow: 'sm',
				text: (f: ConfigFile) => formatBytes(f.size)
			},
			{
				label: m.files_col_modified(),
				hideBelow: 'md',
				text: (f: ConfigFile) => formatDateTime(f.mtime)
			}
		]}
	>
		{#snippet actions(f: ConfigFile)}
			<Button onclick={() => (editing = f.path)} variant="secondary" class="tap">
				<PencilIcon />{m.apps_config_files_edit()}
			</Button>
		{/snippet}
	</RecordTable>
</SectionCard>

<FileEditorDialog bind:path={editing} onsaved={() => void invalidate(REFRESH.app)} />

<FileManager data={files} {base} actionPrefix="fs_" scope="app" user={appUser} />
