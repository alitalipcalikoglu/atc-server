<script lang="ts">
	import { resolve } from '$app/paths';
	import FileCogIcon from '@lucide/svelte/icons/file-cog';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FileManager from '#lib/components/files/FileManager.svelte';
	import { editHref } from '#lib/files.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import type { ConfigFile, FileListData } from '#lib/server/files-view.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let {
		appId,
		files,
		configFiles,
		hasRelease
	}: {
		appId: string;
		files: FileListData;
		/** package.json, .env and the ecosystem file of the current release, when present. */
		configFiles: ConfigFile[];
		hasRelease: boolean;
	} = $props();

	const base = $derived(`/apps/${appId}?tab=files`);
	const edit = (path: string) => resolve(localizeHref(editHref(path, base)) as ResolvablePath);
</script>

<Card.Root data-testid="app-config-files">
	<Card.Header>
		<Card.Title><h2>{m.apps_config_files_title()}</h2></Card.Title>
		<Card.Description>{m.apps_config_files_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if configFiles.length === 0}
			<EmptyState
				icon={FileCogIcon}
				title={hasRelease ? m.apps_config_files_none() : m.apps_config_files_no_release()}
				description={m.apps_config_files_empty_desc()}
			/>
		{:else}
			<RecordTable
				label={m.apps_config_files_title()}
				items={configFiles}
				rowKey={(f: ConfigFile) => f.path}
				row={(f: ConfigFile) => ({ 'data-config-file': f.name })}
				columns={[
					{ label: m.files_col_name(), main: true, mono: true, text: (f: ConfigFile) => f.name },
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
					<Button href={edit(f.path)} variant="secondary" class="tap">
						<PencilIcon />{m.apps_config_files_edit()}
					</Button>
				{/snippet}
			</RecordTable>
		{/if}
	</Card.Content>
</Card.Root>

<FileManager data={files} {base} actionPrefix="fs_" scope="app" />
