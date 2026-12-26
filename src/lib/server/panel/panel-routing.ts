// How the panel's own address redirects: plain HTTP to HTTPS, and its www (or bare) twin to it.
// The address itself stays in ORIGIN; these two choices are a setting the Caddy config reads.
import type { Db } from '#lib/server/db/index.js';
import { getSetting } from '#lib/server/settings.js';
import type { Canonical } from '#lib/site-rules.js';

export type PanelRouting = { https: boolean; canonical: Canonical };
export const DEFAULT_PANEL_ROUTING: PanelRouting = { https: true, canonical: 'none' };

export function panelRouting(db?: Db): PanelRouting {
	return getSetting('panel_routing', db) ?? DEFAULT_PANEL_ROUTING;
}

/** The other name that is sent on to the panel's address; null without a twin. */
export function panelTwin(domain: string | null, canonical: Canonical): string | null {
	if (!domain || domain.startsWith('*.')) return null;
	if (canonical === 'www' && domain.startsWith('www.')) return domain.slice(4);
	if (canonical === 'apex' && !domain.startsWith('www.')) return `www.${domain}`;
	return null;
}
