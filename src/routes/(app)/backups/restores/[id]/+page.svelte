<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import { act } from '#lib/action-url.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDateTime } from '#lib/format.js';
	import { filesHref } from '#lib/files.js';
	import { href } from '#lib/href.js';
	import { RESTORE_TABS, type RestoreItem } from '#lib/restore.js';
	import * as m from '#lib/paraglide/messages.js';
	import SaveFirst from './SaveFirst.svelte';
	import RestoreAllTab from './RestoreAllTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const kindLabels = {
		site: m.restore_tab_site,
		app: m.restore_tab_app,
		database: m.restore_tab_database,
		docker: m.restore_tab_docker,
		folder: m.restore_tab_folder,
		panel: m.restore_tab_panel,
		server: m.restore_tab_server
	};
	const tabLabels = { all: m.restore_tab_all, ...kindLabels };
	const descriptions = {
		site: m.restore_desc_site,
		app: m.restore_desc_app,
		database: m.restore_desc_database,
		docker: m.restore_desc_docker,
		folder: m.restore_desc_folder,
		panel: m.restore_desc_panel,
		server: m.restore_desc_server
	};
	let query = $state(addressQuery());
	let jobId = $state<string | null>(null);
	let chosen = $state<RestoreItem | null>(null);
	let asking = $state(false);
	let newerImages = $state(false);

	const items = $derived(data.items.filter((i) => i.kind === data.tab));
	const saveHelp = (i: RestoreItem): string =>
		i.kind === 'database'
			? m.restore_save_first_database()
			: i.kind === 'docker' && i.id.startsWith('stack:')
				? m.restore_save_first_stack()
				: m.restore_save_first_whole();
	const effect = (i: RestoreItem): string =>
		i.kind === 'panel'
			? m.restore_confirm_panel({ name: i.name })
			: i.kind === 'server'
				? m.restore_confirm_server({ name: i.name })
				: i.kind === 'folder' && i.exists
					? m.restore_confirm_folder({ name: i.name })
					: i.exists
						? m.restore_confirm_replace({ name: i.name })
						: m.restore_confirm_new({ name: i.name });
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.restore_title()} · ${m.nav_backups()}`} />

<PageHeader title={m.restore_title()} back={href('/backups?tab=snapshots')}>
	{#snippet meta()}
		{data.takenAt
			? m.restore_taken({ time: formatDateTime(data.takenAt) })
			: m.restore_opened({ time: formatDateTime(data.openedAt) })}
	{/snippet}
</PageHeader>

<UnreadNotice
	reason={data.unread?.reason}
	scope="backups"
	title={data.unread?.what === 'docker'
		? m.restore_unread_docker_title()
		: m.restore_unread_repo_title()}
/>

{#if data.unreadable > 0}
	<Notice
		tone="warn"
		title={m.restore_unreadable({ count: data.unreadable })}
		testid="restore-unreadable"
	/>
{/if}

{#snippet nameCell(i: RestoreItem)}
	<span class="font-medium">{i.name}</span>
	{#if i.blocked}
		<Muted>{i.blocked}</Muted>
	{/if}
{/snippet}
{#snippet stateCell(i: RestoreItem)}
	{#if i.blocked}
		<StatusBadge tone="warn" text={m.restore_state_blocked()} />
	{:else if i.exists}
		<StatusBadge tone="ok" text={m.restore_state_replace()} />
	{:else}
		<StatusBadge tone="info" text={m.restore_state_new()} />
	{/if}
{/snippet}

<!-- another record on the same route starts its parts over: nothing of the one before stays -->
{#key data.runId}
	<PageTabs tabs={RESTORE_TABS} labels={tabLabels} value={data.tab}>
		{#snippet children(t: keyof typeof tabLabels)}
			{#if t === 'all'}
				<RestoreAllTab
					items={data.items}
					labels={kindLabels}
					failed={data.failed}
					onjob={(id: string) => (jobId = id)}
				/>
			{:else}
				<SectionCard title={tabLabels[t]()} description={descriptions[t]()} layout="stack">
					{#snippet tools()}
						<SearchField
							id="restore-search"
							label={m.restore_search()}
							count={items.length}
							bind:value={query}
						/>
						<RefreshButton scope="backups" />
					{/snippet}
					{#if data.failed}
						<FormError title={m.restore_load_error()} message={data.failed} />
					{:else}
						<RecordTable
							label={tabLabels[t]()}
							testid="restore-items"
							{items}
							{query}
							match={(i: RestoreItem) => [i.name, i.id, i.detail]}
							rowKey={(i: RestoreItem) => i.id}
							row={(i: RestoreItem) => ({
								'data-testid': 'restore-item',
								'data-id': i.id,
								'data-blocked': i.blocked !== null
							})}
							empty={{
								icon: ArchiveIcon,
								title: m.restore_empty_title(),
								description: m.restore_empty_desc()
							}}
							columns={[
								{ label: m.restore_col_name(), wrap: true, cell: nameCell },
								{
									label: m.restore_col_detail(),
									hideBelow: 'md',
									wrap: true,
									muted: true,
									text: (i: RestoreItem) => i.detail
								},
								{ label: m.restore_col_state(), hideBelow: 'sm', cell: stateCell }
							]}
						>
							{#snippet actions(i: RestoreItem)}
								{#if i.blocked && i.files}
									<Button variant="ghost" class="tap" href={href(filesHref(i.files))}>
										{m.restore_folder_open()}
									</Button>
								{/if}
								<Button
									variant="outline"
									class="tap"
									disabled={i.blocked !== null}
									onclick={() => {
										chosen = i;
										newerImages = false;
										asking = true;
									}}
								>
									{m.restore_button()}
								</Button>
							{/snippet}
						</RecordTable>
					{/if}
				</SectionCard>
			{/if}
		{/snippet}
	</PageTabs>
{/key}

{#if chosen}
	<FormDialog
		bind:open={asking}
		danger={chosen.exists}
		title={m.restore_confirm_title({ name: chosen.name })}
		description={effect(chosen)}
		action={act('place')}
		fields={{ kind: chosen.kind, id: chosen.id }}
		submitLabel={m.restore_submit()}
		onjob={(id: string) => (jobId = id)}
	>
		{#if chosen.exists && chosen.kind !== 'server'}
			<SaveFirst id="restore-save-first" help={saveHelp(chosen)} />
		{/if}
		{#if chosen.kind === 'docker'}
			<SwitchField
				id="restore-newer-images"
				name="newerImages"
				values={['1', '0']}
				label={m.restore_newer_images()}
				bind:checked={newerImages}
			/>
			<Muted>{m.restore_newer_images_help()}</Muted>
		{/if}
	</FormDialog>
{/if}
<JobDialog bind:jobId title={m.restore_job()} />
