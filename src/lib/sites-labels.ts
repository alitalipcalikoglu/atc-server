// Message lookups for sites shared by the list's dialogs and the site page.
import * as m from '#lib/paraglide/messages.js';
import type { SiteView } from '#lib/sites.js';
import type { Canonical } from '#lib/site-rules.js';

/** What deleting the site removes: a static site also loses its files. */
export const siteDeleteDesc = (site: Pick<SiteView, 'id' | 'kind' | 'domains'>): string => {
	const args = { domains: site.domains.join(', '), dir: `/srv/sites/${site.id}` };
	return site.kind === 'static' ? m.sites_delete_desc_static(args) : m.sites_delete_desc(args);
};

export const canonicalLabels: Record<Canonical, () => string> = {
	none: m.siterules_canonical_none,
	www: m.siterules_canonical_www,
	apex: m.siterules_canonical_apex
};
