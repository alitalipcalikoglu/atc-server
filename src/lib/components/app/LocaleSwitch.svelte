<script lang="ts">
	import { href } from '#lib/href.js';
	import { page } from '$app/state';
	import { getLocale, locales } from '#lib/paraglide/runtime.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	const names = { tr: m.locale_name_tr, en: m.locale_name_en } as const;
	const current = $derived(getLocale());
</script>

<nav aria-label={m.locale_label()} class="flex items-center gap-1">
	{#each locales as locale (locale)}
		<Button
			href={href(page.url.pathname + page.url.search, locale)}
			variant={locale === current ? 'secondary' : 'ghost'}
			aria-current={locale === current ? 'true' : undefined}
			hreflang={locale}
			data-sveltekit-reload
			class="px-2.5 uppercase"
			title={names[locale]()}
		>
			{locale}
		</Button>
	{/each}
</nav>
