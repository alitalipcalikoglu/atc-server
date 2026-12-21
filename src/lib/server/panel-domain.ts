// Changing the panel's own domain / TLS mode: Caddy learns the new host first, the agent rewrites
// panel.env, then the panel restarts a moment later. The caller shows a countdown and sends the
// browser to the new origin; the old origin keeps answering until the restart.
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { domainSchema, type PanelSite } from '#lib/server/caddy/config.js';
import { config } from '#lib/server/config.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { oneAtATime } from '#lib/server/one-at-a-time.js';
import {
	applyCaddy,
	applyCaddyOnBoot,
	domainConflicts,
	listSites,
	panelSite,
	SiteError
} from '#lib/server/sites.js';
import { panelRouting, panelTwin, type PanelRouting } from '#lib/server/panel-routing.js';
import { setSetting } from '#lib/server/settings.js';
import { canonicalHost, CANONICAL_CHOICES } from '#lib/site-rules.js';
import type { AgentLike } from '#lib/server/deploy.js';
import * as m from '#lib/paraglide/messages.js';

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

/** One change of the panel's address at a time: each starts from where the one before left it. */
const addressTurn = oneAtATime();
/**
 * The address the panel's configuration names once a change wrote it: the running panel still has
 * the old one until its restart, and a change in that window starts from the new one.
 */
let written: PanelSite | null = null;

type Deps = { db?: Db; agent?: AgentLike; apply?: typeof applyCaddy; currentHost?: string };
const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function setPanelDomain(
	raw: PanelDomainInput,
	deps: Deps = {}
): Promise<{ origin: string; changed: boolean; saved: boolean }> {
	return addressTurn(() => changeAddress(raw, deps));
}

/** Tests: forget what an earlier change wrote. */
export const forgetWrittenAddress = (): void => void (written = null);

async function changeAddress(
	raw: PanelDomainInput,
	deps: Deps
): Promise<{ origin: string; changed: boolean; saved: boolean }> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const input = panelDomainInput.parse(raw);
	// the choice of www or the bare name decides which of the two the panel answers at
	const domain = input.domain ? canonicalHost(input.domain, input.canonical) : null;
	const tls = Boolean(domain) && input.tls;
	const routing: PanelRouting = { https: input.https, canonical: input.canonical };
	const twin = panelTwin(domain, routing.canonical);
	const current = written ?? panelSite();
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
	// not have. What cannot be taken back is said with the error, and Caddy is tried again in the
	// background, as at every start (applyCaddyOnBoot follows the configuration the panel runs with)
	const back = async (cause: unknown, configWritten: boolean): Promise<never> => {
		const failed: string[] = [];
		if (configWritten)
			await a
				.call(
					'panel.config.set',
					{ domain: current.domain, tls: current.tls, fallbackHost },
					{ timeoutMs: 15_000 }
				)
				.catch((e: unknown) => failed.push(m.panel_domain_back_config({ error: why(e) })));
		setSetting('panel_routing', before, db);
		await apply(db, current).catch((e: unknown) => {
			failed.push(m.panel_domain_back_caddy({ error: why(e) }));
			void applyCaddyOnBoot(() => apply(db, current), undefined, 'panel address taken back');
		});
		if (!failed.length) throw cause;
		log.error({ err: cause, failed }, 'panel address change not taken back');
		throw new Error(m.panel_domain_back_failed({ error: why(cause), steps: failed.join(' ') }), {
			cause
		});
	};
	try {
		await a.call('panel.config.set', { domain, tls, fallbackHost }, { timeoutMs: 15_000 });
	} catch (e) {
		// review: the agent may have written it and only its answer was lost: the old address is
		// written again too (the same write twice changes nothing)
		return back(e, true);
	}
	const wasLeaving = leaving;
	leaving = current.tls && !tls;
	try {
		await a.call('panel.restart', { delayMs: RESTART_DELAY_MS });
	} catch (e) {
		leaving = wasLeaving;
		return back(e, true);
	}
	written = next;
	return { origin, changed: true, saved: true };
}
