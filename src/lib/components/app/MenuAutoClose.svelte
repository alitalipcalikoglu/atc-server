<script lang="ts">
	// On phones the menu lies over the page: choosing a page in it puts it away. Inside Sidebar.Provider.
	import { afterNavigate } from '$app/navigation';
	import { useSidebar } from '#lib/components/ui/sidebar/index.js';

	const sidebar = useSidebar();
	afterNavigate(() => sidebar.setOpenMobile(false));
</script>
