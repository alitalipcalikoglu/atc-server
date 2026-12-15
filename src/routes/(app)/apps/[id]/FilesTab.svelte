<script lang="ts">
	import { resolve } from '$app/paths';
	import FileCogIcon from '@lucide/svelte/icons/file-cog';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FileManager from '#lib/components/files/FileManager.svelte';
	import { editHref } from '#lib/files.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import type { ConfigFile, FileListData } from '#lib/server/files-view.js';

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
			<Table.Root aria-label={m.apps_config_files_title()}>
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.files_col_name()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.files_col_size()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.files_col_modified()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.files_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each configFiles as f (f.path)}
						<Table.Row data-config-file={f.name}>
							<Table.Cell class="font-mono text-sm">{f.name}</Table.Cell>
							<Table.Cell class="hidden whitespace-nowrap sm:table-cell">
								{formatBytes(f.size)}
							</Table.Cell>
							<Table.Cell class="hidden whitespace-nowrap md:table-cell">
								{formatDateTime(f.mtime)}
							</Table.Cell>
							<Table.Cell class="text-right">
								<Button href={edit(f.path)} variant="secondary" class="tap">
									<PencilIcon />{m.apps_config_files_edit()}
								</Button>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>

<FileManager data={files} {base} actionPrefix="fs_" scope="app" />
