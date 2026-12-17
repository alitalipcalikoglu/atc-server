import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { listApps } from '#lib/server/apps.js';
import { listCertRows } from '#lib/server/certs.js';
import { getCaddyInfo } from '#lib/server/caddy/status.js';
import { config } from '#lib/server/config.js';
import { currentPanelDomain } from '#lib/server/panel-domain.js';
import {
	createSiteAction,
	deleteSiteAction,
	httpsAction,
	panelDomainAction,
	removeCertsAction,
	renewCertAction,
	toggleSiteAction,
	updateSiteAction
} from '#lib/server/site-actions.js';
import { listSites, parseDomains } from '#lib/server/sites.js';
import { certStatus } from '#lib/sites.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['sites', 'certificates', 'panel'] as const;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.sites);
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('sites')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	// the site rows and the create dialog need the app names; the panel tab shows neither
	const apps = tab === 'sites' ? listApps().map((a) => ({ id: a.id, name: a.name })) : [];
	const names = new Map(apps.map((a) => [a.id, a.name]));
	const caddy = tab === 'sites' ? await getCaddyInfo() : null;
	const now = Date.now();
	const sites = listSites().map((s) => ({
		id: s.id,
		name: s.name,
		domains: parseDomains(s),
		kind: s.kind,
		upstream: s.upstream ?? '',
		appId: s.appId ?? '',
		appName: s.appId ? (names.get(s.appId) ?? s.appId) : '',
		tls: s.tls,
		spa: s.spa,
		enabled: s.enabled,
		cert: certStatus({ tls: s.tls, domains: parseDomains(s), certs: caddy?.certs ?? null, now })
	}));
	return {
		tab,
		apps,
		sites,
		caddy,
		certs: tab === 'certificates' ? await listCertRows() : null,
		panel: { ...currentPanelDomain(), origin: config.ORIGIN ?? '' }
	};
};

export const actions: Actions = {
	create: createSiteAction,
	update: updateSiteAction,
	toggle: toggleSiteAction,
	https: httpsAction,
	delete: deleteSiteAction,
	panel: panelDomainAction,
	renewCert: renewCertAction,
	removeCerts: removeCertsAction
};
