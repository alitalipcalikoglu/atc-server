<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { Path } from '$app/types';
	import { getLocale, localizeHref, locales } from '#lib/paraglide/runtime.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	const names = { tr: m.locale_name_tr, en: m.locale_name_en } as const;
	const current = $derived(getLocale());
</script>

<nav aria-label={m.locale_label()} class="flex items-center gap-1">
	{#each locales as locale (locale)}
		<Button
			href={resolve(localizeHref(page.url.pathname + page.url.search, { locale }) as Path)}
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
