<script lang="ts">
	// The other servers, in a window over any page.
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import ServerList from '#lib/components/servers/ServerList.svelte';
	import { bustCaches } from '#lib/bust-caches.js';
	import { OnOpen } from '#lib/on-open.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ServerView } from '#lib/servers.js';

	let { open = $bindable(false), first }: { open?: boolean; first: readonly ServerView[] } =
		$props();

	const asked = new OnOpen<{ servers: ServerView[] }>('/api/servers');
	const servers = $derived(asked.value?.servers ?? first);
	// every change made here loads the page behind again: the list follows it
	const behind = untrack(() => page.data);
	$effect(() => {
		if (page.data !== behind) void untrack(() => asked.load());
	});
	async function refresh(): Promise<void> {
		await bustCaches('servers');
		await asked.load();
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content size="lg" phoneFull data-testid="servers-window">
		<Dialog.Header>
			<div class="flex min-w-0 items-center gap-2">
				<DocsLink doc="servers" />
				<Dialog.Title>{m.nav_servers()}</Dialog.Title>
			</div>
			<Dialog.Description>{m.servers_page_desc()} {m.servers_desc()}</Dialog.Description>
		</Dialog.Header>
		<!-- one height for a short and a long list: the window does not jump while it is changed -->
		<div class="flex h-[70vh] min-w-0 flex-col gap-4 overflow-y-auto">
			<ServerList {servers} onrefresh={refresh} />
		</div>
	</Dialog.Content>
</Dialog.Root>
