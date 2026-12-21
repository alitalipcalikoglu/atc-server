// Changing the panel's own domain / TLS mode: Caddy learns the new host first, the agent rewrites
// panel.env, then the panel restarts a moment later. The caller shows a countdown and sends the
// browser to the new origin; the old origin keeps answering until the restart.
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { domainSchema, type PanelSite } from '#lib/server/caddy/config.js';
import { config } from '#lib/server/config.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { applyCaddy, domainConflicts, listSites, panelSite, SiteError } from '#lib/server/sites.js';
import { panelRouting, panelTwin, type PanelRouting } from '#lib/server/panel-routing.js';
import { setSetting } from '#lib/server/settings.js';
import { canonicalHost, CANONICAL_CHOICES } from '#lib/site-rules.js';
import type { AgentLike } from '#lib/server/deploy.js';

export const panelDomainInput = z.object({
	domain: z.union([z.literal(''), domainSchema]),
	tls: z.boolean(),
	/** Plain HTTP to HTTPS (with `tls`). */
	https: z.boolean(),
	canonical: z.enum(CANONICAL_CHOICES)
});
export type PanelDomainInput = z.infer<typeof panelDomainInput>;

export const RESTART_DELAY_MS = 1500;

/** 30 days: long enough to count, and a domain that loses HTTPS is not locked out for a year. */
export const HSTS_SECONDS = 30 * 24 * 60 * 60;
let leaving = false;
/** HTTPS was just switched off: until the restart, browsers are told to forget that they need it. */
export const leavingHttps = (): boolean => leaving;

/** The origin the browser must use after the change. */
export function nextOrigin(
	input: Pick<PanelDomainInput, 'domain' | 'tls'>,
	fallbackHost: string
): string {
	if (!input.domain) return `http://${fallbackHost}`;
	return `${input.tls ? 'https' : 'http'}://${input.domain}`;
}

export function currentPanelDomain(db?: Db): PanelDomainInput {
	const p = panelSite();
	return { domain: p.domain ?? '', tls: p.tls, ...panelRouting(db) };
}

export async function setPanelDomain(
	raw: PanelDomainInput,
	deps: { db?: Db; agent?: AgentLike; apply?: typeof applyCaddy; currentHost?: string } = {}
): Promise<{ origin: string; changed: boolean; saved: boolean }> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const input = panelDomainInput.parse(raw);
	// the choice of www or the bare name decides which of the two the panel answers at
	const domain = input.domain ? canonicalHost(input.domain, input.canonical) : null;
	const tls = Boolean(domain) && input.tls;
	const routing: PanelRouting = { https: input.https, canonical: input.canonical };
	const twin = panelTwin(domain, routing.canonical);
	const current = panelSite();
	const before = panelRouting(db);
	const fallbackHost = deps.currentHost ?? new URL(config.ORIGIN ?? 'http://127.0.0.1').hostname;
	const origin = nextOrigin({ domain: domain ?? '', tls }, fallbackHost);
	const moved = current.domain !== domain || current.tls !== tls;
	const rerouted = before.https !== routing.https || before.canonical !== routing.canonical;
	if (!moved && !rerouted) return { origin, changed: false, saved: false };
	if (
		domain &&
		domainConflicts([domain, ...(twin ? [twin] : [])], listSites(db), undefined, {
			...current,
			domain: null,
			twin: null
		}).length
	)
		throw new SiteError('domain', 'domain belongs to a site');
	const next: PanelSite = { domain, port: current.port, tls, twin, https: routing.https };
	const apply = deps.apply ?? applyCaddy;
	await apply(db, next);
	setSetting('panel_routing', routing, db);
	// the address stays: Caddy alone changes, nothing restarts
	if (!moved) return { origin, changed: false, saved: true };
	// a step that fails takes the ones before it back: Caddy never serves an address the panel does
	// not have, and a start reads the configuration Caddy follows (applyCaddyOnBoot)
	const back = async () => {
		setSetting('panel_routing', before, db);
		await apply(db, current).catch(() => undefined);
	};
	try {
		await a.call('panel.config.set', { domain, tls, fallbackHost }, { timeoutMs: 15_000 });
	} catch (e) {
		await back();
		throw e;
	}
	const wasLeaving = leaving;
	leaving = current.tls && !tls;
	try {
		await a.call('panel.restart', { delayMs: RESTART_DELAY_MS });
	} catch (e) {
		leaving = wasLeaving;
		await a
			.call(
				'panel.config.set',
				{ domain: current.domain, tls: current.tls, fallbackHost },
				{ timeoutMs: 15_000 }
			)
			.catch(() => undefined);
		await back();
		throw e;
	}
	return { origin, changed: true, saved: true };
}
