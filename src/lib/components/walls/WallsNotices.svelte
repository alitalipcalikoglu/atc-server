<script lang="ts">
	// What keeps a limit from holding: rules the server did not take, containers outside them.
	import Notice from '#lib/components/app/Notice.svelte';
	import { openReasons, type EgressView } from '#lib/walls.js';
	import * as m from '#lib/paraglide/messages.js';

	let { view }: { view: Pick<EgressView, 'error' | 'open'> } = $props();
</script>

{#if view.error !== null}
	<Notice tone="warn" title={m.egress_failed_title()}>
		{m.egress_failed({ why: view.error })}
	</Notice>
{/if}
{#if view.open.length}
	<Notice tone="warn" title={m.egress_open_title()}>
		{#each view.open as o (o.container)}
			<p><strong>{o.container}</strong>: {openReasons[o.reason]()}</p>
		{/each}
	</Notice>
{/if}
