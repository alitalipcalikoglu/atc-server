<script lang="ts">
	// The key that opens the first account of a panel installed from here, shown on request.
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import { routeAction } from '#lib/action-url.js';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ServerView } from '#lib/servers.js';

	let { server = $bindable(null) }: { server: ServerView | null } = $props();

	let shown = $state<{ token: string; url: string } | null>(null);
	$effect(() => {
		if (!server) shown = null;
	});
</script>

<FormDialog
	bind:open={() => server !== null, (open) => !open && (server = null)}
	title={m.servers_setup_title({ name: server?.name ?? '' })}
	description={m.servers_setup_desc()}
	action={routeAction('/servers', 'setupKey')}
	fields={{ id: server?.id ?? '' }}
	submitLabel={m.servers_setup_show()}
	disabled={shown !== null}
	keepOpen
	onsuccess={(data: Record<string, unknown>) => {
		if (typeof data.token === 'string' && typeof data.url === 'string')
			shown = { token: data.token, url: data.url };
	}}
>
	{#if shown}
		<CommandBlock command={shown.token} label={m.servers_setup_copy()} />
		<Button
			href={shown.url}
			target="_blank"
			rel="noopener noreferrer"
			variant="secondary"
			class="tap justify-self-start"
		>
			<ExternalLinkIcon aria-hidden="true" />
			{m.servers_setup_page()}
		</Button>
	{/if}
</FormDialog>
