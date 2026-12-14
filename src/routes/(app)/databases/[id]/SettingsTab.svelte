<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import type { ActiveDatabase, DatabaseSummary } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		database,
		active = $bindable(null)
	}: { database: DatabaseSummary; active: ActiveDatabase } = $props();
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.db_danger_title()}</h2></Card.Title>
		<Card.Description>{m.db_danger_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<SettingRow label={m.db_delete_label()} description={m.db_delete_help()}>
			{#snippet control()}
				<Button
					type="button"
					variant="outline"
					class="tap border-destructive/50 text-destructive hover:text-destructive"
					onclick={() => (active = { kind: 'delete', database })}
				>
					{m.db_delete()}
				</Button>
			{/snippet}
		</SettingRow>
	</Card.Content>
</Card.Root>
