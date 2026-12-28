<script lang="ts">
	// The page's document, opened in a new tab; it sits in the page header's actions.
	import BookOpenIcon from '@lucide/svelte/icons/book-open';
	import { page } from '$app/state';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { docUrl, type DocName } from '#lib/docs-links.js';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	/** `tab`: the document opens at what it says of this tab. */
	let { doc, tab }: { doc: DocName; tab?: string } = $props();
	const version = $derived((page.data as { panelVersion?: string | null }).panelVersion);
</script>

<HeaderIconButton
	label={m.docs_link()}
	title={m.docs_link_title()}
	icon={BookOpenIcon}
	href={docUrl(doc, version, tab, getLocale())}
	external
	testid="docs-link"
/>
