// A site that opens to the administrator alone: the site of an app whose first visitor could take it
// over. Caddy asks for a cookie that only the link here gives; one rule, so any site can have it.
import { randomBytes } from 'node:crypto';
import { type Db, getDb } from '#lib/server/db/index.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { log } from '#lib/server/log.js';
import { listSites, type SiteRow } from '#lib/server/sites/site-rows.js';
import { readSiteRules, saveSiteRules } from '#lib/server/sites/site-rules.js';
import { siteView } from '#lib/server/sites/sites.js';
import { EMPTY_RULES, type SiteRules } from '#lib/server/caddy/site-schema.js';
import { type GateView, gateLink, siteUrl } from '#lib/sites.js';
import { isLoopback } from '#lib/shared/node/loopback.js';
import { errMessage } from '#lib/shared/error-message.js';

/** Long enough to set an app up; a link that leaked is worth nothing after it. */
const GATE_MS = 7 * 86_400_000;
const untilOf = (now: number): string => new Date(now + GATE_MS).toISOString();
/** A new link; the one before and the browsers it let in are worth nothing from then on. */
export const newGate = (now = Date.now()): Pick<SiteRules, 'gate' | 'gateUntil'> => ({
	gate: randomBytes(18).toString('base64url'),
	gateUntil: untilOf(now)
});

/** Closes a new site to everybody but the one who gets its link. */
export function closeNew(id: string, db: Db = getDb()): void {
	saveSiteRules(id, { ...EMPTY_RULES, ...newGate() }, db);
}

/** Links of before they had an end (1.89.0) get one, counted from now. */
export function endGates(db: Db = getDb(), now = Date.now()): void {
	for (const row of listSites(db)) {
		const rules = readSiteRules(row);
		if (rules?.gate && rules.gateUntil === null)
			saveSiteRules(row.id, { ...rules, gateUntil: untilOf(now) }, db);
	}
}

/** The link that lets a browser into the site; null: the site is open, or off. */
export function gateOf(row: SiteRow | null, now = Date.now()): GateView | null {
	const rules = row && readSiteRules(row);
	const url = row && siteUrl(siteView(row));
	if (!rules?.gate || !url) return null;
	const { gate, gateUntil: until } = rules;
	const over = until === null || Date.parse(until) <= now;
	return { link: over ? null : gateLink(url, gate), until, plain: url.startsWith('http:') };
}

/** Ports of the server that lead to the app of a site past its gate, as its containers run now. */
export async function pastGate(row: Pick<SiteRow, 'container'>): Promise<string[]> {
	const [stack] = row.container?.split('/') ?? [];
	if (!stack) return [];
	const all = await listContainers(true).catch((e: unknown) => {
		log.warn({ err: errMessage(e) }, 'gate: the ports of the app could not be read');
		return [];
	});
	const its = all.filter((c) => c.composeProject === stack);
	const ports = its.flatMap((c) =>
		c.ports
			.filter((p) => p.host !== null && p.proto === 'tcp' && !isLoopback(p.ip ?? ''))
			.map((p) => String(p.host))
	);
	return [...new Set([...ports, ...its.filter((c) => c.hostNetwork).map((c) => c.name)])];
}
