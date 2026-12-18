<script lang="ts">
	// Whether a Node release picked for an app is an LTS one: a badge when it is, a warning when it
	// is not (only suggested when no LTS release fits). Repository inspect and Node versions use it.
	import Notice from '#lib/components/app/Notice.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { version, lts }: { version: string; lts: boolean } = $props();
</script>

{#if lts}
	<StatusBadge tone="ok" text={m.apps_node_lts_badge()} />
{:else}
	<Notice tone="warn" title={m.apps_node_not_lts_title({ version })} testid="node-not-lts">
		{m.apps_node_not_lts_desc({ version })}
	</Notice>
{/if}
