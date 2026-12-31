<script lang="ts">
	// "A new version is ready · Reload": the waiting service worker takes over only on this click,
	// so a form being filled in is never reloaded away under the user.
	// (it loads the page anew: what its name says)
	// dup-check: allow icon-twice
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import { Button } from '#lib/components/ui/button/index.js';
	import { pwa } from '#lib/pwa.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
</script>

{#if pwa.updateReady}
	<div
		class="pointer-events-none fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-50 flex justify-center px-4"
	>
		<div
			role="status"
			data-testid="update-banner"
			class="pointer-events-auto flex min-w-0 flex-wrap items-center gap-3 rounded-lg border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-lg"
		>
			<span class="min-w-0">{m.pwa_update_ready()}</span>
			<Button class="tap" onclick={() => pwa.applyUpdate()}>
				<RefreshCwIcon aria-hidden="true" />
				{m.pwa_update_reload()}
			</Button>
		</div>
	</div>
{/if}
