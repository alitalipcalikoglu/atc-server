<script lang="ts">
	import { resolve } from '$app/paths';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { dbStateTone, ENGINES, imageVersion, type ActiveDatabase } from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import DatabaseDialogs from './DatabaseDialogs.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let active = $state<ActiveDatabase>(null);

	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);
</script>

<PageTitle section={m.nav_databases()} />

<PageHeader title={m.nav_databases()}>
	{#snippet meta()}{m.db_desc()}{/snippet}
	{#snippet actions()}
		<Button class="tap" disabled={!data.dockerReady} onclick={() => (active = { kind: 'create' })}>
			{m.db_new()}
		</Button>
	{/snippet}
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
	<Card.Header>
		<Card.Title><h2>{m.db_list_title()}</h2></Card.Title>
		<Card.Description>{m.db_list_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if data.databases.length === 0}
			<EmptyState icon={DatabaseIcon} title={m.db_empty_title()} description={m.db_empty_desc()} />
		{:else}
			<Table.Root aria-label={m.db_table_label()} data-testid="databases-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.db_col_database()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.db_col_image()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.db_col_port()}</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each data.databases as d (d.id)}
						<Table.Row data-testid="database-row" data-id={d.id} data-name={d.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									<a
										class="tap flex min-w-0 items-center font-medium break-all hover:underline"
										href={href(`/databases/${d.id}`)}
									>
										{d.name}
									</a>
									<div class="min-w-0 text-sm break-all text-muted-foreground md:hidden">
										{d.image} ·
										{d.port ? m.db_port({ port: d.port }) : m.db_port_docker_only()}
									</div>
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
										<StatusBadge tone="info" text={ENGINES[d.engine].label} />
										<span data-testid="database-state" data-state={d.state ?? 'missing'}>
											<StatusBadge tone={dbStateTone(d.state)} text={dbStateLabel(d.state)} />
										</span>
									</div>
								</div>
							</Table.Cell>
							<Table.Cell class="hidden text-sm md:table-cell">
								<span class="font-mono break-all">{d.image}</span>
								<span class="block text-muted-foreground">
									{m.db_version({ version: imageVersion(d.image) })}
								</span>
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap md:table-cell">
								{d.port ? m.db_port({ port: d.port }) : m.db_port_docker_only()}
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>

<DatabaseDialogs bind:active />
