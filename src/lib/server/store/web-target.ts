// Where the page of an installed app is, and what follows when a new version moves it: the sites that
// led to the old place lead to the new one, and back again when the version is taken back.
import { applyCaddy } from '#lib/server/caddy/load.js';
import { type Db } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';
import { composeServices } from '#lib/server/docker/stacks.js';
import {
	askHttp,
	checkContainer,
	resolveContainerSites
} from '#lib/server/sites/container-sites.js';
import { getSite, listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { readSiteRules } from '#lib/server/sites/site-rules.js';
import { listsPort } from '#lib/server/store/compose-import.js';
import { type Answer } from '#lib/server/store/page-answers.js';
import { type InstallRow } from '#lib/server/store/store.js';
import { addressKeys, type StoreTemplate } from '#lib/store.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

const place = z.object({ service: z.string(), port: z.number() });
export type WebPlace = z.infer<typeof place>;

/** What the installed version is known by when a newer one is judged against it. */
const shape = z.object({
	/** The service and port of its page; null: it has none. */
	web: place.nullable(),
	/** The fields whose value it puts into an address. */
	inAddress: z.array(z.string())
});
export type InstallShape = z.infer<typeof shape>;

export const shapeOf = (t: Pick<StoreTemplate, 'web' | 'compose'>): string =>
	JSON.stringify({
		web: t.web ? { service: t.web.service, port: t.web.port } : null,
		inAddress: [...addressKeys(t.compose)]
	} satisfies InstallShape);
/** Null: installed before the panel kept it. */
export const readShape = (row: Pick<InstallRow, 'shape'>): InstallShape | null =>
	row.shape ? shape.parse(JSON.parse(row.shape)) : null;

const same = (a: WebPlace | null, b: WebPlace): boolean =>
	a !== null && a.service === b.service && a.port === b.port;
/** The place inside this stack a site leads to; null: it leads elsewhere. */
const leadsTo = (stack: string, s: SiteRow | undefined): WebPlace | null =>
	s?.kind === 'container' && s.container?.startsWith(`${stack}/`) && s.containerPort
		? { service: s.container.slice(stack.length + 1), port: s.containerPort }
		: null;
const ownSite = (row: Pick<InstallRow, 'siteId'>, db: Db): SiteRow | undefined =>
	row.siteId ? getSite(row.siteId, db) : undefined;

/** Where the page of the version that runs now is. */
export function webNow(
	row: InstallRow,
	t: Pick<StoreTemplate, 'web'>,
	db: Db
): StoreTemplate['web'] {
	const known = readShape(row);
	if (known) return known.web ? { domain: 'optional', ...known.web } : undefined;
	const own = leadsTo(row.stack, ownSite(row, db));
	return own ? { domain: 'optional', ...own } : t.web;
}

/** The sites that move with the page of an app, written into the way back before they do. */
export const webMove = z.object({ from: place, to: place, sites: z.array(z.string()) });
export type WebMove = z.infer<typeof webMove>;

/**
 * The move a new version makes necessary; null: none. A site somebody pointed at another port of the
 * app is left alone. For an app installed before the panel kept where its page is, the place its site
 * leads to counts, once the new file has no such service or port any more.
 */
export function plannedMove(
	row: InstallRow,
	before: string,
	t: Pick<StoreTemplate, 'web' | 'compose'>,
	db: Db
): WebMove | null {
	if (!t.web) return null;
	const to = { service: t.web.service, port: t.web.port };
	const known = readShape(row);
	const from = known ? known.web : leadsTo(row.stack, ownSite(row, db));
	if (!from || same(from, to)) return null;
	const gone =
		!composeServices(t.compose).includes(from.service) ||
		(listsPort(before, from.service, from.port) && !listsPort(t.compose, from.service, from.port));
	if (!known && !gone) return null;
	const sites = listSites(db)
		.filter((s) => same(leadsTo(row.stack, s), from))
		.map((s) => s.id);
	return sites.length ? { from, to, sites } : null;
}

/**
 * Points the sites of a move at its new place, or back at the old one. One that somebody pointed
 * elsewhere meanwhile stays as it is.
 */
export async function moveSites(
	stack: string,
	move: WebMove,
	back: boolean,
	db: Db
): Promise<void> {
	const [from, to] = back ? [move.to, move.from] : [move.from, move.to];
	const container = `${stack}/${to.service}`;
	// the panel's own port on the server's network is no place for a site
	if (!back) await checkContainer(container, to.port, true);
	db.transaction(() => {
		for (const id of move.sites)
			if (same(leadsTo(stack, getSite(id, db)), from))
				db.update(site).set({ container, containerPort: to.port }).where(eq(site.id, id)).run();
	});
	await resolveContainerSites();
	await applyCaddy();
}

/** Where the web server of this machine takes visitors; a test has one of its own. */
export const front = { http: 80, https: 443 };
/** What the site of an app answers its visitors; null: it has none, or it is closed on purpose. */
export async function siteAnswers(
	stack: string,
	siteId: string | null,
	db: Db
): Promise<Answer | null> {
	const s = siteId ? getSite(siteId, db) : undefined;
	if (!s?.enabled || !leadsTo(stack, s) || readSiteRules(s)?.maintenance.on) return null;
	const domain = parseDomains(s)[0]?.replace('*', 'www');
	if (!domain) return null;
	const tls = s.tls !== 'none';
	// the way a visitor's browser comes: by its name, to the web server of this machine
	return askHttp({ host: '127.0.0.1', port: tls ? front.https : front.http }, domain, tls);
}
