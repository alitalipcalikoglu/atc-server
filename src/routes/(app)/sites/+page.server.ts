import { forReader } from '#lib/server/auth/reader.js';
import { getRules } from '#lib/server/notify/events.js';
import { z } from 'zod';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { listApps } from '#lib/server/apps/apps.js';
import { listCertRows } from '#lib/server/sites/certs.js';
import { getCaddyInfo } from '#lib/server/caddy/status.js';
import { config } from '#lib/server/config.js';
import { currentPanelDomain } from '#lib/server/panel/panel-domain.js';
import {
	createSiteAction,
	deleteSiteAction,
	httpsAction,
	removeCertsAction,
	renewCertAction,
	toggleSiteAction,
	updateSiteAction
} from '#lib/server/sites/site-actions.js';
import { panelDomainAction } from '#lib/server/panel/panel-domain-actions.js';
import {
	caddyEmailAction,
	caddyHeadersAction,
	proxyClientCaAction,
	proxyClientCaRemoveAction,
	proxyCloudflareAction,
	proxyLookAction,
	proxyRangesAction,
	uploadCertAction
} from '#lib/server/sites/site-front-actions.js';
import { proxyView } from '#lib/server/sites/trusted-proxies.js';
import { caddyOptions } from '#lib/server/caddy/options.js';
import { containerTargets } from '#lib/server/sites/container-sites.js';
import { listSites, parseDomains } from '#lib/server/sites/site-rows.js';
import { siteView } from '#lib/server/sites/sites.js';
import { certStatus } from '#lib/sites.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { listChecks } from '#lib/server/uptime/checks.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['sites', 'certificates', 'panel', 'proxy'] as const;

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
	const warnDays = getRules().certDays;
	// the site rows flag the ones their uptime check found not responding
	const down = new Set(
		tab === 'sites'
			? listChecks()
					.filter((c) => c.targetKind === 'site' && c.enabled && c.state === 'down')
					.map((c) => c.targetId)
			: []
	);
	const sites = listSites().map((s) => ({
		down: down.has(s.id),
		...siteView(s, s.appId ? (names.get(s.appId) ?? s.appId) : ''),
		cert: certStatus({
			tls: s.tls,
			domains: parseDomains(s),
			certs: caddy?.certs ?? null,
			now,
			warnDays
		})
	}));
	return forReader(event, {
		tab,
		apps,
		sites,
		targets: tab === 'sites' && mayChange(event) ? await containerTargets() : [],
		dnsReady: dnsSettings() !== null,
		caddy,
		certs: tab === 'certificates' ? await listCertRows() : null,
		proxies: tab === 'proxy' ? proxyView() : null,
		caddyOptions: tab === 'proxy' ? caddyOptions() : null,
		panel: {
			...currentPanelDomain(undefined, event.request.headers.get('host')),
			origin: config.ORIGIN ?? ''
		}
	});
};

export const actions: Actions = {
	create: createSiteAction,
	update: updateSiteAction,
	toggle: toggleSiteAction,
	https: httpsAction,
	delete: deleteSiteAction,
	panel: panelDomainAction,
	renewCert: renewCertAction,
	removeCerts: removeCertsAction,
	uploadCert: uploadCertAction,
	proxyCloudflare: proxyCloudflareAction,
	proxyClientCa: proxyClientCaAction,
	proxyClientCaRemove: proxyClientCaRemoveAction,
	proxyLook: proxyLookAction,
	proxyRanges: proxyRangesAction,
	caddyEmail: caddyEmailAction,
	caddyHeaders: caddyHeadersAction
};
