<script lang="ts">
	// On phones the menu lies over the page: while it is open the page under it stays still (the
	// menu scrolls on its own), and choosing a page in it puts it away. Inside Sidebar.Provider.
	import { afterNavigate } from '$app/navigation';
	import { untrack } from 'svelte';
	import { useSidebar } from '#lib/components/ui/sidebar/index.js';
	import { lockPageScroll } from '#lib/scroll-lock.js';

	const sidebar = useSidebar();
	afterNavigate(() => sidebar.setOpenMobile(false));
	$effect(() => {
		if (!(sidebar.isMobile && sidebar.openMobile)) return;
		return untrack(() => lockPageScroll());
	});
</script>
