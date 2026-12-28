// Changing the panel's own domain / TLS mode: Caddy learns the new host first, the agent rewrites
// panel.env, then the panel restarts a moment later. The caller shows a countdown and sends the
// browser to the new origin; the old origin keeps answering until the restart.
import { errMessage } from '#lib/shared/error-message.js';
import { isIP } from 'node:net';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { domainSchema, type PanelSite } from '#lib/server/caddy/site-schema.js';
import { config } from '#lib/server/config.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { fake } from '#lib/server/fake.js';
import { log } from '#lib/server/log.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { applyCaddy, applyCaddyOnBoot } from '#lib/server/caddy/load.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { SiteError } from '#lib/server/sites/sites.js';
import { panelRouting, panelTwin, type PanelRouting } from '#lib/server/panel/panel-routing.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { endAllSessions } from '#lib/server/auth/sessions.js';
import { interfaceIp } from '#lib/server/host/server-identity.js';
import { canonicalHost, CANONICAL_CHOICES } from '#lib/site-rules.js';
import type { AgentLike } from '#lib/server/agent/client.js';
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
	return `${input.tls ? 'https' : 'http'}://${input.domain || fallbackHost}`;
}

/**
 * The address a request was sent to, when it names one: `203.0.113.7:8080` and `[2001:db8::1]`
 * do, a name does not. The machine's own (`127.0.0.1` through a tunnel) says nothing about where
 * the server is reached and is not one either.
 */
export function addressOf(host: string | null | undefined): string | null {
	const h = (host ?? '').trim().toLowerCase();
	const v6 = /^\[([0-9a-f:.]+)\](?::\d{1,5})?$/.exec(h)?.[1];
	const v4 = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?$/.exec(h)?.[1];
	const address = v6 && isIP(v6) === 6 ? v6 : v4 && isIP(v4) === 4 ? v4 : null;
	if (!address || /^(127\.|0\.0\.0\.0$|::1?$)/.test(address)) return null;
	return address;
}

/** An address as the host of a URL: IPv6 in brackets. */
export const hostOf = (address: string): string => (isIP(address) === 6 ? `[${address}]` : address);

/**
 * Where the server is reached when nothing said so yet (the panel had a domain and was opened by
 * it): a public address of a network card, else the one an outside service last saw, else the
 * first address of a card.
 */
async function serverAddress(a: AgentLike, db: Db): Promise<string> {
	// an agent that does not answer does not keep the panel where it is: what is known decides
	const { network } = await a
		.call('system.settings', {}, { timeoutMs: 5_000 })
		.catch(() => ({ network: [] as OpResult<'system.settings'>['network'] }));
	const first = network.flatMap((n) => n.ipv4).map((x) => x.split('/')[0])[0];
	return interfaceIp(network) ?? getSetting('public_ip', db)?.ip ?? first ?? '127.0.0.1';
}

export type PanelAddress = PanelDomainInput & {
	/** Without a domain: the address the panel's certificate is made for, null over plain http. */
	address: string | null;
	/** The address this page was opened at, when it was opened by one. */
	here: string | null;
};

export function currentPanelDomain(db?: Db, host?: string | null): PanelAddress {
	const p = panelSite();
	return {
		domain: p.domain ?? '',
		tls: p.tls,
		...panelRouting(db),
		address: p.tls ? (p.address ?? null) : null,
		here: addressOf(host)
	};
}

/** One change of the panel's address at a time: each starts from where the one before left it. */
const addressTurn = oneAtATime();
/**
 * The address the panel's configuration names once a change wrote it: the running panel still has
 * the old one until its restart, and a change in that window starts from the new one.
 */
let written: PanelSite | null = null;

type Deps = {
	db?: Db;
	agent?: AgentLike;
	apply?: typeof applyCaddy;
	/** The Host header of the request that asks: without a domain the panel moves to its address. */
	host?: string | null;
	/** Asks whether a new name leads here; without it nothing is asked. */
	leadsHere?: (host: string) => Promise<void>;
};
const why = (e: unknown): string => errMessage(e);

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
	// without a domain too: the server's address then, with a certificate of Caddy's own authority
	const { tls } = input;
	const routing: PanelRouting = { https: input.https, canonical: input.canonical };
	const twin = panelTwin(domain, routing.canonical);
	const current = written ?? panelSite();
	const before = panelRouting(db);
	const originHost = new URL(config.ORIGIN ?? 'http://127.0.0.1').hostname;
	// without a domain the panel is opened by address: the one this request was sent to (behind a
	// cloud NAT no network card has it), else the one it has, else what the server knows of itself.
	// The certificate of HTTPS without a domain is made for it and for nothing else: Caddy answers
	// a connection that names no host with the certificate of the address it arrived at first.
	// (before: an emptied domain kept the old name as the address, so it could never be taken off)
	const address = domain
		? null
		: (addressOf(deps.host) ??
			current.address ??
			addressOf(originHost) ??
			(await serverAddress(a, db)));
	const fallbackHost = address ? hostOf(address) : originHost;
	const origin = nextOrigin({ domain: domain ?? '', tls }, fallbackHost);
	const moved =
		current.domain !== domain ||
		current.tls !== tls ||
		// HTTPS without a domain, opened at another address than its certificate names
		(!domain && tls && (current.address ?? null) !== address);
	const rerouted = before.https !== routing.https || before.canonical !== routing.canonical;
	if (!moved && !rerouted) return { origin, changed: false, saved: false };
	if (
		domain &&
		domainConflicts(
			[domain, ...(twin ? [twin] : [])],
			listSites(db),
			undefined,
			{
				...current,
				domain: null,
				twin: null
			},
			db
		).length
	)
		throw new SiteError('domain', 'domain belongs to a site');
	if (domain && current.domain !== domain) await deps.leadsHere?.(domain);
	const next: PanelSite = {
		domain,
		port: current.port,
		socket: current.socket,
		tls,
		twin,
		https: routing.https,
		address
	};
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
					{
						domain: current.domain,
						tls: current.tls,
						fallbackHost: current.address ? hostOf(current.address) : fallbackHost
					},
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
		// the agent may have written it and only its answer was lost: the old address is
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
	// what was opened over plain http crossed the network as it was: none of it goes on over HTTPS,
	// where a session is no longer tied to its address (a panel on stand-ins never restarts into it)
	if (!current.tls && tls && !fake()) endAllSessions(db);
	return { origin, changed: true, saved: true };
}
