<script lang="ts">
	import type { ConnectionInfo } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';
	import ConnectionPanel from '../ConnectionPanel.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let { info }: { info: ConnectionInfo } = $props();
	let revealed = $state(false);
</script>

<SectionCard title={m.db_conn_title()} description={m.db_conn_desc()}>
	<ConnectionPanel {info} bind:revealed />
</SectionCard>
