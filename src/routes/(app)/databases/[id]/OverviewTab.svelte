<script lang="ts">
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import {
		dbStateKey,
		ENGINES,
		imageVersion,
		type ActiveDatabase,
		type DatabaseSummary
	} from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import ReplaceIcon from '@lucide/svelte/icons/replace';
	import HammerIcon from '@lucide/svelte/icons/hammer';
	import CircleArrowUpIcon from '@lucide/svelte/icons/circle-arrow-up';
	import SquareIcon from '@lucide/svelte/icons/square';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import type { ConnectionInfo } from '#lib/databases.js';
	import ConnectionCard from './ConnectionCard.svelte';
	import PlaceNotice from './PlaceNotice.svelte';

	type Overview = {
		volume: string;
		/** The server that runs it now instead of this one. */
		movedTo: string | null;
		/** It stops when no other server says it may go on. */
		guarded: boolean;
		/** `making`: its first setup runs; `failed`: that never got as far as a container. */
		setup: 'done' | 'making' | 'failed';
		createdAt: string;
	};
	let {
		database,
		overview,
		connection,
		active = $bindable(null)
	}: {
		database: DatabaseSummary;
		overview: Overview;
		connection: ConnectionInfo | null;
		active: ActiveDatabase;
	} = $props();
	const key = $derived(dbStateKey(database.state));

	const items = $derived([
		{ label: m.db_kv_state(), value: dbStateLabel(database.state) },
		{ label: m.db_kv_engine(), value: ENGINES[database.engine].label },
		{ label: m.db_kv_image(), value: database.image, mono: true },
		{ label: m.db_kv_version(), value: imageVersion(database.image), mono: true },
		{ label: m.db_kv_container(), value: database.containerName, mono: true },
		{
			label: m.db_kv_port(),
			value: database.port ? String(database.port) : m.db_port_docker_only()
		},
		{ label: m.db_kv_volume(), value: overview.volume, mono: true },
		{ label: m.db_kv_created(), value: formatDateTime(overview.createdAt) }
	]);
</script>

<PlaceNotice id={database.id} name={database.name} {...overview} />
<CardGrid>
	<SectionCard title={m.db_overview_title()} description={m.db_overview_desc()}>
		{#snippet tools()}
			<RefreshButton scope="database" />
			{#if key === 'unknown'}
				<!-- nothing is offered for a container whose state was not read -->
			{:else if key !== 'missing'}
				{#if key === 'running'}
					<HeaderIconButton
						label={m.docker_update()}
						icon={CircleArrowUpIcon}
						onclick={() => (active = { kind: 'upgrade', database })}
					/>
					<HeaderIconButton
						label={m.db_version()}
						icon={ReplaceIcon}
						onclick={() => (active = { kind: 'version', database })}
					/>
					<HeaderIconButton
						label={m.db_stop()}
						icon={SquareIcon}
						onclick={() => (active = { kind: 'stop', database })}
					/>
				{:else}
					<HeaderIconButton
						label={m.db_start()}
						icon={PlayIcon}
						onclick={() => (active = { kind: 'start', database })}
					/>
				{/if}
				<HeaderIconButton
					label={m.db_restart()}
					icon={RotateCwIcon}
					onclick={() => (active = { kind: 'restart', database })}
				/>
			{:else if overview.setup !== 'making'}
				<HeaderIconButton
					label={overview.setup === 'failed' ? m.db_retry() : m.db_rebuild()}
					icon={HammerIcon}
					onclick={() =>
						(active = { kind: overview.setup === 'failed' ? 'retry' : 'rebuild', database })}
				/>
			{/if}
		{/snippet}

		{#if key === 'missing' && overview.setup === 'making'}
			<Notice tone="info" title={m.db_making_title()} testid="database-making">
				{m.db_making_desc()}
			</Notice>
		{:else if key === 'missing' && overview.setup === 'failed'}
			<Notice tone="err" title={m.db_unmade_title()} testid="database-unmade">
				{m.db_unmade_desc()}
			</Notice>
		{:else if key === 'missing'}
			<Notice tone="err" title={m.db_lost_title()} testid="database-lost">
				{m.db_lost_desc({ container: database.containerName, volume: overview.volume })}
			</Notice>
		{/if}

		<KeyValue {items} />
	</SectionCard>

	{#if connection}<ConnectionCard id={database.id} info={connection} />{/if}
</CardGrid>
