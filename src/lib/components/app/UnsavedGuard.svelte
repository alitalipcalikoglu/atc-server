<script lang="ts">
	// Asks before a page with text that was not saved is left (see #lib/unsaved.ts). Once in the
	// app's layout. A reload or a closed browser tab is asked about by the browser itself.
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { hasUnsaved, leaveQuestion } from '#lib/unsaved.js';

	/** Where the user was going; `delta` for a step in the history (the back gesture). */
	let target = $state<{ url: URL; delta: number | undefined } | null>(null);
	let asking = $state(false);
	let allowed = false;

	beforeNavigate((nav) => {
		const question = leaveQuestion({
			unsaved: hasUnsaved(),
			allowed,
			willUnload: nav.willUnload,
			hasTarget: nav.to !== null
		});
		if (question === 'go') return;
		nav.cancel();
		if (question === 'browser' || !nav.to) return;
		target = { url: nav.to.url, delta: nav.type === 'popstate' ? nav.delta : undefined };
		asking = true;
	});
	afterNavigate(() => {
		allowed = false;
	});

	function leave(): void {
		const to = target;
		if (!to) return;
		allowed = true;
		if (to.delta) history.go(to.delta);
		else void goto(to.url);
	}
</script>

<ConfirmButton
	bind:open={asking}
	trigger={false}
	label={m.unsaved_leave()}
	title={m.unsaved_leave_title()}
	description={m.unsaved_leave_desc()}
	confirmLabel={m.unsaved_leave()}
	onconfirm={leave}
/>
