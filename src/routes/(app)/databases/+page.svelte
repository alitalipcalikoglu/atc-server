<script lang="ts">
	import { resolve } from '$app/paths';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { dbStateTone, type ActiveDatabase, engineTitle } from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import DatabaseDialogs from './DatabaseDialogs.svelte';
	import type { PageProps } from './$types';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let { data }: PageProps = $props();
	let active = $state<ActiveDatabase>(null);
	let query = $state('');
	const visible = $derived(
		data.databases.filter((d) => matchesQuery(query, d.name, d.id, d.image, d.port))
	);

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);

	type Database = PageProps['data']['databases'][number];
</script>

{#snippet databaseCell(d: Database)}
	<!-- one line on wide screens: keeps the row as tall as one with a button -->
	<div class="md:py-1.5">
		<RowTitle name={d.name} href={href(`/databases/${d.id}`)}>
			<StatusBadge tone="info" text={engineTitle(d.engine, d.image)} />
			<span data-testid="database-state" data-state={d.state ?? 'missing'}>
				<StatusBadge tone={dbStateTone(d.state)} text={dbStateLabel(d.state)} />
			</span>
		</RowTitle>
	</div>
	<div class="min-w-0 text-sm break-all text-muted-foreground md:hidden">
		{d.image} · {d.port ?? m.db_port_docker_only()}
	</div>
{/snippet}

<PageTitle section={m.nav_databases()} />

<PageHeader title={m.nav_databases()}>
	{#snippet meta()}{m.db_desc()}{/snippet}
</PageHeader>

{#if !data.dockerReady}
	<Alert.Root data-testid="docker-missing">
		<Alert.Title>{m.db_no_docker_title()}</Alert.Title>
		<Alert.Description>
			{m.db_no_docker_desc()}
			<a class="underline" href={href('/docker')}>{m.db_no_docker_link()}</a>
		</Alert.Description>
	</Alert.Root>
{/if}

<Card.Root>
	<ListHeader title={m.db_list_title()} description={m.db_list_desc()}>
		{#if data.databases.length > 0}
			<SearchField id="database-filter" label={m.db_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="databases" />
		<AddButton
			label={m.db_new()}
			disabled={!data.dockerReady}
			onclick={() => (active = { kind: 'create' })}
		/>
	</ListHeader>
	<Card.Content>
		{#if data.databases.length === 0}
			<EmptyState icon={DatabaseIcon} title={m.db_empty_title()} description={m.db_empty_desc()} />
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<RecordTable
				label={m.db_table_label()}
				testid="databases-table"
				items={visible}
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
		{/if}
	</Card.Content>
</Card.Root>

<DatabaseDialogs bind:active />
