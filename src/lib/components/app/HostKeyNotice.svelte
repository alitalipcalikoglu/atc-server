<script lang="ts">
	// The keys another server shows for itself, to be compared on that server before anything is
	// sent there.
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		fingerprints,
		help,
		command
	}: {
		fingerprints: string[];
		/** Where to compare them, and what to do when they differ. */
		help: string;
		/** Prints them on that server. */
		command: string;
	} = $props();
</script>

<Notice tone="info">
	<div class="flex min-w-0 flex-col gap-2" data-testid="host-key">
		{#each fingerprints as fingerprint (fingerprint)}
			<p class="font-medium wrap-anywhere">{m.servers_install_fingerprint({ fingerprint })}</p>
		{/each}
		<p>{help}</p>
		<CommandBlock {command} label={m.servers_install_fingerprint_copy()} />
	</div>
</Notice>
