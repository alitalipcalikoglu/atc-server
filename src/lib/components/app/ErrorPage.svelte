<script lang="ts">
	// What a page that cannot be shown says: the reader's language and theme, a way on. Inside the
	// panel's layout the navigation stays around it.
	import { page } from '$app/state';
	import FileQuestionIcon from '@lucide/svelte/icons/file-question-mark';
	import HourglassIcon from '@lucide/svelte/icons/hourglass';
	import LockIcon from '@lucide/svelte/icons/lock';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import { Button } from '#lib/components/ui/button/index.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import PageTitle from './PageTitle.svelte';

	const KINDS = {
		missing: {
			icon: FileQuestionIcon,
			title: m.error_page_missing,
			text: m.error_page_missing_desc
		},
		denied: { icon: LockIcon, title: m.error_page_denied, text: m.error_page_denied_desc },
		busy: { icon: HourglassIcon, title: m.error_page_busy, text: m.error_page_busy_desc },
		failed: {
			icon: TriangleAlertIcon,
			title: m.error_page_failed,
			text: m.error_page_failed_desc
		}
	} as const;
	const kind = $derived(
		KINDS[
			page.status === 404
				? 'missing'
				: page.status === 403
					? 'denied'
					: page.status === 503
						? 'busy'
						: 'failed'
		]
	);
	const Icon = $derived(kind.icon);
</script>

<PageTitle section={kind.title()} />
<div class="flex flex-col items-center gap-3 px-4 py-16 text-center" data-testid="error-page">
	<Icon class="size-10 text-muted-foreground" aria-hidden="true" />
	<h1 class="text-2xl font-semibold tracking-tight">{kind.title()}</h1>
	<p class="max-w-md text-sm text-muted-foreground">{kind.text()}</p>
	<p class="text-xs text-muted-foreground">{m.error_page_code({ status: page.status })}</p>
	{#if page.error?.id}
		<p class="text-xs text-muted-foreground select-all" data-testid="error-id">
			{m.error_page_id({ id: page.error.id })}
		</p>
	{/if}
	<div class="mt-2 flex flex-wrap justify-center gap-2">
		<Button href={href('/')}>{m.error_page_home()}</Button>
		{#if page.status !== 404 && page.status !== 403}
			<Button variant="secondary" href={page.url.href} data-sveltekit-reload>
				{m.error_page_retry()}
			</Button>
		{/if}
	</div>
</div>
