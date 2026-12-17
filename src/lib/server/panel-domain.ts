// Changing the panel's own domain / TLS mode: Caddy learns the new host first, the agent rewrites
// panel.env, then the panel restarts a moment later. The caller shows a countdown and sends the
// browser to the new origin; the old origin keeps answering until the restart.
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { domainSchema, type PanelSite } from '#lib/server/caddy/config.js';
import { config } from '#lib/server/config.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { applyCaddy, domainConflicts, listSites, panelSite, SiteError } from '#lib/server/sites.js';
import type { AgentLike } from '#lib/server/deploy.js';

export const panelDomainInput = z.object({
	domain: z.union([z.literal(''), domainSchema]),
	tls: z.boolean()
});
export type PanelDomainInput = z.infer<typeof panelDomainInput>;

export const RESTART_DELAY_MS = 1500;

/** 30 days: long enough to count, and a domain that loses HTTPS is not locked out for a year. */
export const HSTS_SECONDS = 30 * 24 * 60 * 60;
let leaving = false;
/** HTTPS was just switched off: until the restart, browsers are told to forget that they need it. */
export const leavingHttps = (): boolean => leaving;

/** The origin the browser must use after the change. */
export function nextOrigin(input: PanelDomainInput, fallbackHost: string): string {
	if (!input.domain) return `http://${fallbackHost}`;
	return `${input.tls ? 'https' : 'http'}://${input.domain}`;
}

export function currentPanelDomain(): PanelDomainInput {
	const p = panelSite();
	return { domain: p.domain ?? '', tls: p.tls };
}

export async function setPanelDomain(
	raw: PanelDomainInput,
	deps: { db?: Db; agent?: AgentLike; apply?: typeof applyCaddy; currentHost?: string } = {}
): Promise<{ origin: string; changed: boolean }> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const input = panelDomainInput.parse(raw);
	const domain = input.domain || null;
	const tls = Boolean(domain) && input.tls;
	const current = panelSite();
	const fallbackHost = deps.currentHost ?? new URL(config.ORIGIN ?? 'http://127.0.0.1').hostname;
	const origin = nextOrigin({ domain: domain ?? '', tls }, fallbackHost);
	if (current.domain === domain && current.tls === tls) return { origin, changed: false };
	if (
		domain &&
		domainConflicts([domain], listSites(db), undefined, { ...current, domain: null }).length
	)
		throw new SiteError('domain', 'domain belongs to a site');
	const next: PanelSite = { domain, port: current.port, tls };
	await (deps.apply ?? applyCaddy)(db, next);
	await a.call('panel.config.set', { domain, tls, fallbackHost }, { timeoutMs: 15_000 });
	leaving = current.tls && !tls;
	await a.call('panel.restart', { delayMs: RESTART_DELAY_MS });
	return { origin, changed: true };
}
