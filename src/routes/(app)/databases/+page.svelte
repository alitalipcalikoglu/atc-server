<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import DockerSetup from '#lib/components/docker/DockerSetup.svelte';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { dbStateTone, type ActiveDatabase, engineTitle } from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import DatabaseDialogs from './DatabaseDialogs.svelte';
	import StandbyCard from './StandbyCard.svelte';
	import type { PageProps } from './$types';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import { dbStateKey } from '#lib/databases.js';

	let { data }: PageProps = $props();
	let active = $state<ActiveDatabase>(null);
	let query = $state(addressQuery());

	type Database = PageProps['data']['databases'][number];
</script>

{#snippet databaseCell(d: Database)}
	<!-- one line on wide screens: keeps the row as tall as one with a button -->
	<div class="md:py-1.5">
		<RowTitle name={d.name} href={href(`/databases/${d.id}`)}>
			<StatusBadge tone="info" text={engineTitle(d.engine, d.image)} />
			<span
				data-testid="database-state"
				data-state={dbStateKey(d.state) === 'running' || dbStateKey(d.state) === 'stopped'
					? d.state
					: dbStateKey(d.state)}
			>
				<StatusBadge tone={dbStateTone(d.state)} text={dbStateLabel(d.state)} />
				{#if d.imageUpdate}
					<StatusBadge tone="info" text={m.docker_image_update()} />
				{/if}
			</span>
		</RowTitle>
	</div>
	<div class="min-w-0 text-sm wrap-anywhere text-muted-foreground md:hidden">
		{d.image} · {d.port ?? m.db_port_docker_only()}
	</div>
{/snippet}

<PageTitle section={m.nav_databases()} />

<PageHeader title={m.nav_databases()}>
	{#snippet meta()}{m.db_desc()}{/snippet}
	{#snippet docs()}<DocsLink doc="databases" />{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="databases" />
{#if !data.dockerReady && data.dockerInstalled !== null}
	<Notice title={m.db_no_docker_title()} testid="docker-missing">{m.db_no_docker_desc()}</Notice>
{/if}
<!-- databases run in Docker: it is set up right here, with the Docker page's own part -->
<DockerSetup installed={data.dockerInstalled} ready={data.dockerReady} />

<SectionCard title={m.db_list_title()} description={m.db_list_desc()}>
	{#snippet tools()}
		<SearchField
			count={data.databases.length}
			id="database-filter"
			label={m.db_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="databases" />
		<AddButton
			label={m.db_new()}
			disabled={!data.dockerReady}
			onclick={() => (active = { kind: 'create' })}
		/>
	{/snippet}

	<RecordTable
		label={m.db_table_label()}
		testid="databases-table"
		items={data.databases}
		empty={{ icon: DatabaseIcon, title: m.db_empty_title(), description: m.db_empty_desc() }}
		{query}
		match={(d: Database) => [d.name, d.id, d.image, d.port]}
		rowKey={(d: Database) => d.id}
		row={(d: Database) => ({
			'data-testid': 'database-row',
			'data-id': d.id,
			'data-name': d.name
		})}
		columns={[
			{ label: m.db_col_database(), main: true, cell: databaseCell },
			{
				label: m.db_col_image(),
				hideBelow: 'md',
				mono: true,
				text: (d: Database) => d.image
			},
			{
				label: m.db_col_port(),
				hideBelow: 'md',
				text: (d: Database) => d.port ?? m.db_port_docker_only()
			}
		]}
	/>
</SectionCard>

{#if data.servers.length || data.standbys.length}
	<StandbyCard standbys={data.standbys} servers={data.servers} ready={data.dockerReady} />
{/if}

<DatabaseDialogs bind:active />
