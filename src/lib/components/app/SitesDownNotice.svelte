<script lang="ts">
	// In the confirm of something that stops a container: the sites that stop with it.
	import Notice from '#lib/components/app/Notice.svelte';
	import type { LinkedSite } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';

	let { sites }: { sites: readonly LinkedSite[] } = $props();
	const domains = $derived(sites.filter((s) => s.enabled).flatMap((s) => s.domains));
</script>

{#if domains.length > 0}
	<Notice tone="warn" title={m.docker_sites_down_title()} testid="sites-down">
		{m.docker_sites_down_desc({ domains: domains.join(', ') })}
	</Notice>
{/if}
