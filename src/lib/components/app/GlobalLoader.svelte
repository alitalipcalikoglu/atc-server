<script lang="ts">
	import { navigating } from '$app/state';
	import { loading } from '#lib/loading.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	// Thin indeterminate bar under the top edge while a navigation or a tracked request runs:
	// the page's data is complete once it is gone. In the installed app it sits under the status
	// bar and the notch (the safe area), not behind them; thicker on touch screens.
	const busy = $derived(navigating.to !== null || loading.pending > 0);
</script>

<div
	class="pointer-events-none fixed inset-x-0 top-[env(safe-area-inset-top)] z-[60] h-0.5 overflow-hidden pointer-coarse:h-[3px]"
	data-testid="global-loader"
	data-state={busy ? 'loading' : 'idle'}
>
	{#if busy}
		<div
			class="loader-bar h-full w-1/3 rounded-full bg-primary"
			role="progressbar"
			aria-label={m.common_loading()}
		></div>
	{/if}
</div>
