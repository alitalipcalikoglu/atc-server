<script lang="ts">
	// Opens a tool window from the menu: an icon whose name is its label and its tooltip.
	import type { Component } from 'svelte';
	import { toast } from '#lib/toast.js';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { useSidebar } from '#lib/components/ui/sidebar/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		label,
		icon,
		start,
		testid,
		title,
		look = false
	}: {
		label: string;
		icon: Component;
		start: () => Promise<void>;
		testid: string;
		title?: string;
		/** Changes nothing on the server: read-only accounts get it too. */
		look?: boolean;
	} = $props();

	const sidebar = useSidebar();
	let loading = $state(false);
	async function run(): Promise<void> {
		// on phones the menu lies over the page: it goes away before the window comes
		sidebar.setOpenMobile(false);
		loading = true;
		try {
			await start();
		} catch {
			toast.error(m.tool_window_failed());
		} finally {
			loading = false;
		}
	}
</script>

<HeaderIconButton {label} {title} {icon} {loading} {testid} {look} onclick={() => void run()} />
