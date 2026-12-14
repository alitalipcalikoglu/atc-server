<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import { ENGINES, imageVersion, type DatabaseSummary } from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	type Overview = {
		volume: string;
		createdAt: string;
		status: string | null;
	};
	let { database, overview }: { database: DatabaseSummary; overview: Overview } = $props();

	const none = m.docker_value_none;
	const items = $derived([
		{ label: m.db_kv_state(), value: dbStateLabel(database.state) },
		{ label: m.db_kv_engine(), value: ENGINES[database.engine].label },
		{ label: m.db_kv_image(), value: database.image, mono: true },
		{ label: m.db_kv_version(), value: imageVersion(database.image), mono: true },
		{ label: m.db_kv_container(), value: database.containerName, mono: true },
		{ label: m.db_kv_status(), value: overview.status ?? none() },
		{
			label: m.db_kv_port(),
			value: database.port ? m.db_port({ port: database.port }) : m.db_port_docker_only()
		},
		{ label: m.db_kv_volume(), value: overview.volume, mono: true },
		{ label: m.db_kv_created(), value: formatDateTime(overview.createdAt) }
	]);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.db_overview_title()}</h2></Card.Title>
		<Card.Description>{m.db_overview_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<KeyValue {items} />
	</Card.Content>
</Card.Root>
