<script lang="ts">
	// For a read-only account: a link to a page that only administrators open says so and stays here.
	// The server would send it home. Once in the app's layout, and only for such an account.
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { verdictOf } from '#lib/page-rule.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';

	beforeNavigate((nav) => {
		if (nav.willUnload || !nav.to?.route.id) return;
		const verdict = verdictOf(page.data.openPages?.[nav.to.route.id], nav.to.url.searchParams);
		if (verdict.ok || 'tab' in verdict) return;
		nav.cancel();
		toast.info(m.access_closed());
	});
</script>
