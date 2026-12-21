<script lang="ts">
	// The connection details on the overview: host, port, names and the password behind "Show".
	import PlugZapIcon from '@lucide/svelte/icons/plug-zap';
	import type { ConnectionInfo } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';
	import ConnectionPanel from '../ConnectionPanel.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let { id, info }: { id: string; info: ConnectionInfo } = $props();
	let revealed = $state(false);
	const verbs = new RowActions();
	const test = () =>
		verbs.run('test', { id }, (data) =>
			data.hostPort === null
				? m.db_test_ok()
				: m.db_test_ok_port({ port: String(info.hostPort ?? '') })
		);
</script>

<SectionCard title={m.db_conn_title()} description={m.db_conn_desc()}>
	{#snippet tools()}
		<HeaderIconButton
			icon={PlugZapIcon}
			label={m.db_test()}
			title={m.db_test_help()}
			loading={verbs.busy('test')}
			testid="db-test-connection"
			onclick={() => void test()}
		/>
	{/snippet}
	<ConnectionPanel {info} bind:revealed />
</SectionCard>
