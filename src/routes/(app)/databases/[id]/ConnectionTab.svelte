<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import type { ConnectionInfo } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';
	import ConnectionPanel from '../ConnectionPanel.svelte';

	let { info }: { info: ConnectionInfo } = $props();
	let revealed = $state(false);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.db_conn_title()}</h2></Card.Title>
		<Card.Description>{m.db_conn_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<ConnectionPanel {info} bind:revealed />
	</Card.Content>
</Card.Root>
