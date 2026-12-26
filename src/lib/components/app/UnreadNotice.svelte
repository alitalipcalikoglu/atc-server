<script lang="ts">
	// What a page shows when the server did not answer one of its questions: the reason and a way
	// to ask again, so that an unread list is never taken for an empty one.
	import { invalidate, invalidateAll } from '$app/navigation';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { bustCaches } from '#lib/bust-caches.js';
	import { REFRESH, type RefreshScope } from '#lib/refresh.js';

	let {
		reason,
		scope,
		title = m.unread_title()
	}: {
		/** Why it could not be read; nothing is drawn when it could. */
		reason: string | null | undefined;
		/** The page data to ask for again; all of it when left out. */
		scope?: RefreshScope;
		title?: string;
	} = $props();
	let asking = $state(false);

	async function again(): Promise<void> {
		asking = true;
		try {
			if (scope) {
				await bustCaches(scope);
				await invalidate(REFRESH[scope]);
			} else await invalidateAll();
		} finally {
			asking = false;
		}
	}
</script>

{#if reason}
	<Notice tone="err" {title} testid="unread">
		<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
			<span class="min-w-0 break-words">{m.unread_desc({ reason })}</span>
			<LoadingButton variant="outline" size="sm" class="tap" loading={asking} onclick={again}>
				{m.error_page_retry()}
			</LoadingButton>
		</div>
	</Notice>
{/if}
