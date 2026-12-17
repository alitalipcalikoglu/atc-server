<script lang="ts">
	import Notice from '#lib/components/app/Notice.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { path }: { path: string } = $props();
</script>

<Notice tone="warn" title={m.server_agent_down_title()} testid="agent-down">
	{m.server_agent_down_description({ path })}
</Notice>
