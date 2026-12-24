<script lang="ts">
	// The place of a window's content while it is asked for (see #lib/on-open.svelte.ts), or the
	// reason it did not come.
	import FormError from '#lib/components/app/FormError.svelte';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let { failed = false }: { failed?: boolean } = $props();
</script>

{#if failed}
	<FormError message={m.dialog_load_failed()} />
{:else}
	<div class="flex min-w-0 flex-col gap-3" aria-busy="true" data-testid="dialog-loading">
		<Skeleton class="h-6 w-1/3" />
		<Skeleton class="h-24 w-full" />
		<Skeleton class="h-24 w-full" />
	</div>
{/if}
