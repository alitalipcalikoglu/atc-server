<script lang="ts">
	// In the confirm of deleting a stack: the data its containers keep in its own folder.
	import { onMount } from 'svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { fetchStackData } from '#lib/docker-requests.js';
	import * as m from '#lib/paraglide/messages.js';

	let { stack, removed }: { stack: string; /** The data goes too. */ removed: boolean } = $props();
	const SHOWN = 8;
	let names = $state<string[]>([]);
	onMount(async () => {
		names = (await fetchStackData(stack)) ?? [];
	});
	const list = $derived(names.slice(0, SHOWN).join(', ') + (names.length > SHOWN ? ', …' : ''));
</script>

{#if names.length > 0}
	<Notice
		tone={removed ? 'warn' : 'info'}
		title={removed ? m.docker_stack_data_goes() : m.docker_stack_data_stays()}
		testid="stack-data"
	>
		{list}
	</Notice>
{/if}
