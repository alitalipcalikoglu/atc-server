// Caddy sites: rows in the `site` table, rendered into one Caddy config and loaded atomically through
// the agent. The panel's own route comes from ORIGIN. Pure helpers are exported for tests.
import { standbyPort } from '#lib/server/standby.js';
import { fake } from '#lib/server/fake.js';
import { oneAtATime } from '#lib/server/one-at-a-time.js';
import { changeRule, guardsMayStand, listRules, removeRule } from '#lib/server/vpn/store.js';
import { panelAccess, siteAccess, type SiteAccess } from '#lib/server/vpn/caddy.js';
import { certFilesForCaddy, ensureWildcards } from '#lib/server/dns/wildcard.js';
import { uploadedFor, uploadedForCaddy, uploadedTrustedFor } from '#lib/server/uploaded-certs.js';
import { lookForCloudflare, provenProxies, trustedRanges } from '#lib/server/trusted-proxies.js';
import { panelRouting, panelTwin } from '#lib/server/panel-routing.js';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createHash, randomBytes } from 'node:crypto';
import { caddyOptions } from '#lib/server/caddy/options.js';
import { agent } from '#lib/server/agent/client.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { APP_TARGET, readSiteRules } from '#lib/server/site-rules.js';
import {
	generateCaddyConfig,
	isUpstream,
	asciiDomain,
	domainSchema,
	readableDomain,
	type LoadedCert,
	type PanelSite,
	type Site as CaddySite
} from '#lib/server/caddy/config.js';
import { config } from '#lib/server/config.js';
import { fire, resolve, resolveMissing } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { leadsToPanel, thisPanel, type Panel } from '#lib/server/caddy/panel-target.js';
import { proxyToken } from '../../../server/client-address.mjs';
import { siteRuleKey } from '../../../server/site-rule.mjs';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { app, mailDomain, site } from '#lib/server/db/schema.js';
import { mailWeb, type WebAnswer } from '#lib/server/mail/web.js';
import { log } from '#lib/server/log.js';
import { CONTAINER_REF } from '#lib/docker.js';
import { upstreamVerifiedByDefault, type SiteView } from '#lib/sites.js';

export type SiteRow = typeof site.$inferSelect;
export const SITES_DIR = '/srv/sites';

export const slugSchema = z
	.string()
	.trim()
	.toLowerCase()
	.regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'slug');

/** Lower-case ASCII slug from a display name ("Blog Sitesi" -> "blog-sitesi"). */
export function slugify(name: string): string {
	const map: Record<string, string> = {
		ç: 'c',
		ğ: 'g',
		ı: 'i',
		ö: 'o',
		ş: 's',
		ü: 'u',
		â: 'a',
		î: 'i',
		û: 'u'
	};
	return name
		.toLowerCase()
		.replace(/[çğıöşüâîû]/g, (c) => map[c] ?? c)
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 63);
}

/** The word of the form and of `SiteError` for a target that is the panel's own port. */
export const PANEL_TARGET = 'panel';

/** An address as people paste it: `http://` is what a bare one means, https has its port. */
export function normalUpstream(v: string): string {
	const bare = v.replace(/^http:\/\//, '').replace(/\/+$/, '');
	return /^https:\/\/[a-z0-9.-]+$/.test(bare) ? `${bare}:443` : bare;
}

/** Domains from a textarea: one per line or comma/space separated, deduplicated, lower-case. */
export const domainsField = z
	.string()
	.transform((v) => [
		...new Set(
			v
				.split(/[\s,]+/)
				// the kept form here already: `Çiçek.com` and `xn--iek-1lab.com` are one name
				.map((d) => asciiDomain(d) || d.trim().toLowerCase())
				.filter(Boolean)
		)
	])
	.pipe(z.array(domainSchema).min(1, 'domains').max(20, 'domains'));

export const siteInput = z
	.object({
		name: z.string().trim().min(1).max(80),
		domains: domainsField,
		kind: z.enum(['static', 'proxy', 'app', 'container']),
		upstream: z
			.string()
			.trim()
			.toLowerCase()
			.transform(normalUpstream)
			.pipe(
				z
					.string()
					.refine(isUpstream, 'upstream')
					// the panel is no site of its own (see panel-target.ts)
					.refine((v) => !leadsToPanel(v, thisPanel()), PANEL_TARGET)
			)
			.optional()
			.or(z.literal('').transform(() => undefined)),
		appId: slugSchema.optional().or(z.literal('').transform(() => undefined)),
		container: z
			.string()
			.trim()
			.regex(CONTAINER_REF)
			.optional()
			.or(z.literal('').transform(() => undefined)),
		containerPort: z
			.literal('')
			.transform(() => undefined)
			.or(z.coerce.number().int().min(1).max(65_535))
			.optional(),
		tls: z.enum(['auto', 'none']).default('auto'),
		spa: z.boolean().default(false),
		upstreamVerify: z.boolean().optional()
	})
	.superRefine((v, ctx) => {
		if (v.kind === 'proxy' && !v.upstream)
			ctx.addIssue({ code: 'custom', path: ['upstream'], message: 'required' });
		if (v.kind === 'app' && !v.appId)
			ctx.addIssue({ code: 'custom', path: ['appId'], message: 'required' });
		if (v.kind === 'container')
			for (const path of ['container', 'containerPort'] as const)
				if (!v[path]) ctx.addIssue({ code: 'custom', path: [path], message: 'required' });
	});
export type SiteInput = z.infer<typeof siteInput>;

export function parseDomains(row: Pick<SiteRow, 'domains'>): string[] {
	return z.array(z.string()).parse(JSON.parse(row.domains));
}

export function listSites(db: DbOrTx = getDb()): SiteRow[] {
	return db.select().from(site).orderBy(asc(site.name)).all();
}

/** One page of the sites in name order, and how many there are (the REST API). */
export function sitesPage(
	{ limit, offset }: { limit: number; offset: number },
	db: Db = getDb()
): { rows: SiteRow[]; total: number } {
	return {
		rows: db
			.select()
			.from(site)
			.orderBy(asc(site.name), asc(site.id))
			.limit(limit)
			.offset(offset)
			.all(),
		total:
			db
				.select({ n: sql<number>`count(*)` })
				.from(site)
				.get()?.n ?? 0
	};
}

export function getSite(id: string, db: Db = getDb()): SiteRow | undefined {
	return db.select().from(site).where(eq(site.id, id)).get();
}

/** The panel's own hostname and TLS mode, from ORIGIN; an IP origin has no domain. */
export function panelSite(
	origin: string | undefined = config.ORIGIN,
	port = config.PORT
): PanelSite {
	if (!origin) return { domain: null, port, tls: false };
	const u = new URL(origin);
	const isIp = /^[\d.]+$/.test(u.hostname) || u.hostname.includes(':');
	return {
		domain: isIp || u.hostname === 'localhost' ? null : u.hostname,
		port,
		tls: u.protocol === 'https:',
		// the address it is opened at without a domain: over HTTPS the certificate is made for it
		...(isIp ? { address: u.hostname.replace(/^\[|\]$/g, '') } : {})
	};
}

/** The mail server's name and the pages of its domains; `on`: only while it is switched on. */
function mailNames(db: Db = getDb(), on = false): { mail: string; mailWeb: WebAnswer[] } | null {
	const s = getSetting('mail', db);
	if (!s || (on && !s.enabled)) return null;
	// a site of the owner's that has such a name already keeps it
	const taken = new Set(listSites(db).flatMap(parseDomains));
	return {
		mail: s.hostname,
		mailWeb: mailWeb(s, db.select().from(mailDomain).all()).filter((w) => !taken.has(w.host))
	};
}
const mailHosts = (db?: Db, on = false): string[] => {
	const n = mailNames(db, on);
	return n ? [n.mail, ...n.mailWeb.map((w) => w.host)] : [];
};

/** A domain may belong to one site only, and never to the panel. */
export function domainConflicts(
	domains: string[],
	rows: SiteRow[],
	exceptId?: string,
	panel: PanelSite = panelSite(),
	db?: Db
): string[] {
	const taken = new Map<string, string>();
	if (panel.domain) taken.set(panel.domain, 'panel');
	const twin =
		panel.twin === undefined ? panelTwin(panel.domain, panelRouting(db).canonical) : panel.twin;
	if (twin) taken.set(twin, 'panel');
	for (const name of mailHosts(db)) taken.set(name, 'mail');
	for (const r of rows) if (r.id !== exceptId) for (const d of parseDomains(r)) taken.set(d, r.id);
	return domains.filter((d) => taken.has(d));
}

export class SiteError extends Error {
	constructor(
		public readonly field: string,
		message: string
	) {
		super(message);
	}
}

function checkApp(input: SiteInput, db: Db): void {
	if (input.kind !== 'app') return;
	const found = db.select({ id: app.id }).from(app).where(eq(app.id, input.appId!)).get();
	if (!found) throw new SiteError('appId', 'not found');
}

/** The address itself is filled in by `syncContainerSites`. */
const containerColumns = (input: SiteInput) => ({
	container: input.kind === 'container' ? (input.container ?? null) : null,
	containerPort: input.kind === 'container' ? (input.containerPort ?? null) : null
});

function uniqueId(base: string, rows: SiteRow[]): string {
	const ids = new Set(rows.map((r) => r.id));
	if (!ids.has(base)) return base;
	for (let i = 2; ; i++) if (!ids.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** The id a site of this name would get now. */
export const siteIdFor = (name: string, db: Db = getDb()): string =>
	uniqueId(slugify(name) || 'site', listSites(db));

export function createSite(input: SiteInput, db: Db = getDb()): SiteRow {
	const rows = listSites(db);
	const conflicts = domainConflicts(input.domains, rows, undefined, panelSite(), db);
	if (conflicts.length) throw new SiteError('domains', conflicts.join(', '));
	checkApp(input, db);
	const base = slugify(input.name) || 'site';
	const id = uniqueId(base, rows);
	const now = new Date().toISOString();
	const row: typeof site.$inferInsert = {
		id,
		name: input.name,
		domains: JSON.stringify(input.domains),
		kind: input.kind,
		root: input.kind === 'static' ? `${SITES_DIR}/${id}/current` : null,
		upstream: input.kind === 'proxy' ? (input.upstream ?? null) : null,
		appId: input.kind === 'app' ? (input.appId ?? null) : null,
		...containerColumns(input),
		tls: input.tls,
		spa: input.spa,
		upstreamVerify: upstreamVerifyOf(input),
		enabled: true,
		createdAt: now,
		updatedAt: now
	};
	db.insert(site).values(row).run();
	return getSite(id, db)!;
}

/** Kept only when it differs from what the address says: a later upstream gets its own default. */
const upstreamVerifyOf = (input: SiteInput): boolean | null =>
	input.kind !== 'proxy' ||
	input.upstreamVerify === undefined ||
	input.upstreamVerify === upstreamVerifiedByDefault(input.upstream ?? '')
		? null
		: input.upstreamVerify;

export function updateSite(id: string, input: SiteInput, db: Db = getDb()): SiteRow {
	const existing = getSite(id, db);
	if (!existing) throw new SiteError('id', 'not found');
	const conflicts = domainConflicts(input.domains, listSites(db), id, panelSite(), db);
	if (conflicts.length) throw new SiteError('domains', conflicts.join(', '));
	checkApp(input, db);
	db.update(site)
		.set({
			name: input.name,
			domains: JSON.stringify(input.domains),
			kind: input.kind,
			root: input.kind === 'static' ? (existing.root ?? `${SITES_DIR}/${id}/current`) : null,
			upstream: input.kind === 'proxy' ? (input.upstream ?? null) : null,
			appId: input.kind === 'app' ? (input.appId ?? null) : null,
			...containerColumns(input),
			tls: input.tls,
			spa: input.spa,
			upstreamVerify: upstreamVerifyOf(input),
			updatedAt: new Date().toISOString()
		})
		.where(eq(site.id, id))
		.run();
	return getSite(id, db)!;
}

export function setSiteEnabled(id: string, enabled: boolean, db: Db = getDb()): void {
	db.update(site)
		.set({ enabled, updatedAt: new Date().toISOString() })
		.where(eq(site.id, id))
		.run();
}

/**
 * Sets the HTTPS mode; with `onlyFor` only while the site still has those domains (as stored):
 * a change made meanwhile is not undone. Whether the row was changed.
 */
export function setSiteTls(
	id: string,
	tls: SiteRow['tls'],
	db: Db = getDb(),
	onlyFor?: string
): boolean {
	const where =
		onlyFor === undefined ? eq(site.id, id) : and(eq(site.id, id), eq(site.domains, onlyFor));
	return (
		db.update(site).set({ tls, updatedAt: new Date().toISOString() }).where(where).run().changes > 0
	);
}

/**
 * Puts a row back exactly as it was (or removes it when there was none), but only while it is
 * still what the failed action wrote (`written`): a change saved while Caddy was busy is not
 * undone. Whether it was put back.
 */
export function putSiteBack(
	id: string,
	previous: SiteRow | undefined,
	written: SiteRow | undefined,
	db: Db = getDb()
): boolean {
	if (getSite(id, db)?.updatedAt !== written?.updatedAt) return false;
	if (!previous) deleteSite(id, db);
	else
		db.insert(site).values(previous).onConflictDoUpdate({ target: site.id, set: previous }).run();
	return true;
}

/**
 * Removes the record of a site and its VPN rule. The answer puts both back, unless a site of that
 * name was made meanwhile (then false). A delete Caddy did not take used to bring the record back
 * without its rule: a site only the VPN could reach was open to the internet from the next load on.
 */
export function deleteSite(id: string, db: Db = getDb()): () => boolean {
	const row = getSite(id, db);
	const ruleBack = db.transaction(() => {
		const back = changeRule('site', id, () => removeRule('site', id, db), db);
		db.delete(site).where(eq(site.id, id)).run();
		return back;
	});
	return () =>
		db.transaction(() => {
			if (!row || getSite(id, db)) return false;
			db.insert(site).values(row).run();
			ruleBack();
			return true;
		});
}

/** A row as the pages show it. */
export const siteView = (r: SiteRow, appName = ''): SiteView => ({
	id: r.id,
	name: r.name,
	domains: parseDomains(r),
	readable: parseDomains(r).map(readableDomain),
	kind: r.kind,
	upstream: r.kind === 'proxy' ? (r.upstream ?? '') : '',
	appId: r.appId ?? '',
	appName,
	container: r.container ?? '',
	containerPort: r.containerPort ? String(r.containerPort) : '',
	tls: r.tls,
	spa: r.spa,
	upstreamVerify: r.upstreamVerify,
	enabled: r.enabled,
	unreachable: r.kind === 'container' && !r.upstream,
	closed: readSiteRules(r) === null
});

/** Rows -> generator input; app sites proxy to 127.0.0.1:<app port> and drop out when the app is gone. */
export function toCaddySites(
	rows: SiteRow[],
	apps: Pick<typeof app.$inferSelect, 'id' | 'port'>[],
	access: (r: SiteRow) => SiteAccess = () => ({ vpn: null, ownCert: false }),
	panel: Panel = thisPanel()
): CaddySite[] {
	// during a deploy without a gap the visitors are with the app's stand-in
	const ports = new Map(apps.map((a) => [a.id, standbyPort(a.id) ?? a.port]));
	/**
	 * The forms refuse a target that is the panel's own port; a row from before they did, or one a
	 * container moved onto that port, gets no upstream here: it answers 503, never the panel.
	 */
	const safe = (r: SiteRow, upstream: string | null | undefined): string | undefined => {
		if (!upstream) return undefined;
		if (!leadsToPanel(upstream, panel)) return upstream;
		log.warn({ site: r.id, upstream }, 'a site leads to the panel itself: it answers 503 there');
		return undefined;
	};
	// a public site carries no VPN fields at all
	const vpnOf = (r: SiteRow): Partial<SiteAccess> => {
		const a = access(r);
		return a.vpn === null ? {} : { vpn: a.vpn, ...(a.ownCert ? { ownCert: true } : {}) };
	};
	const rulesOf = (r: SiteRow): Pick<CaddySite, 'rules' | 'paths' | 'closed'> => {
		if (!r.rules) return {};
		const rules = readSiteRules(r);
		if (!rules) return { closed: true };
		const paths = rules.paths.map(({ path, to, strip }) => {
			const id = APP_TARGET.exec(to)?.[1];
			if (!id) {
				const upstream = safe(r, to);
				return { path, strip, ...(upstream ? { upstream } : {}) };
			}
			const port = ports.get(id);
			// an app open to the VPN only stays so behind a path of a public site
			const { vpn } = access({ ...r, id: '', kind: 'app', appId: id });
			return {
				path,
				strip,
				...(port && safe(r, `127.0.0.1:${port}`) ? { upstream: `127.0.0.1:${port}` } : {}),
				...(vpn ? { vpn } : {})
			};
		});
		return { rules, ...(paths.length ? { paths } : {}) };
	};
	const out: CaddySite[] = [];
	for (const r of rows) {
		const domains = parseDomains(r);
		if (r.kind === 'static')
			out.push({
				id: r.id,
				domains,
				kind: 'static',
				root: r.root ?? `${SITES_DIR}/${r.id}/current`,
				tls: r.tls,
				spa: r.spa,
				enabled: r.enabled,
				...rulesOf(r),
				...vpnOf(r)
			});
		else if (r.kind === 'proxy' && r.upstream)
			out.push({
				id: r.id,
				domains,
				kind: 'proxy',
				upstream: safe(r, r.upstream),
				...(r.upstreamVerify === null ? {} : { verify: r.upstreamVerify }),
				tls: r.tls,
				spa: false,
				enabled: r.enabled,
				...rulesOf(r),
				...vpnOf(r)
			});
		else if (r.kind === 'container')
			out.push({
				id: r.id,
				domains,
				kind: 'proxy',
				upstream: safe(r, r.upstream),
				tls: r.tls,
				spa: false,
				enabled: r.enabled,
				...rulesOf(r),
				...vpnOf(r)
			});
		else if (r.kind === 'app' && r.appId && ports.has(r.appId))
			out.push({
				id: r.id,
				domains,
				kind: 'proxy',
				upstream: safe(r, `127.0.0.1:${ports.get(r.appId)}`),
				tls: r.tls,
				spa: false,
				enabled: r.enabled,
				...rulesOf(r),
				...vpnOf(r)
			});
	}
	return out;
}

/** The sites as Caddy's config is made from them. */
export function caddySites(db: Db = getDb()): CaddySite[] {
	const apps = db.select({ id: app.id, port: app.port }).from(app).all();
	return toCaddySites(listSites(db), apps, siteAccess(db));
}

export function buildCaddyConfig(
	db: Db = getDb(),
	panel: PanelSite = panelSite(),
	/** `only`: the panel and this site alone; `closed`: sites that answer 503 instead. */
	pick: { only?: string; closed?: ReadonlySet<string>; sites?: CaddySite[] } = {}
): Record<string, unknown> {
	const routing = panelRouting(db);
	const sites = (pick.sites ?? caddySites(db))
		.filter((s) => pick.only === undefined || s.id === pick.only)
		.map((s) => (pick.closed?.has(s.id) ? { ...s, closed: true } : s));
	return generateCaddyConfig(
		{
			...panel,
			vpn: panelAccess(db),
			proxyToken: proxyToken(config.APP_KEY),
			passwordKey: siteRuleKey(config.APP_KEY),
			twin: panel.twin === undefined ? panelTwin(panel.domain, routing.canonical) : panel.twin,
			https: panel.https ?? routing.https
		},
		sites,
		loadedCerts(db),
		{
			trusted: trustedRanges(db),
			proven: provenProxies(db),
			uploaded: uploadedFor(db),
			uploadedTrusted: uploadedTrustedFor(db),
			...mailNames(db, true),
			...caddyOptions(db)
		}
	);
}

/** Every certificate the panel keeps: the wildcards it got and the ones the owner uploaded. */
const keptCerts = (db: Db) => [...certFilesForCaddy(db), ...uploadedForCaddy(db)];

/** Where the agent wrote each of them (written before every config load). */
export function loadedCerts(db: Db = getDb()): LoadedCert[] {
	return keptCerts(db).map((f) => ({
		certificate: `${CERTS_DIR}/${f.name}.crt`,
		key: `${CERTS_DIR}/${f.name}.key`
	}));
}
const CERTS_DIR = '/etc/caddy/atc-certs';

/** Last config handed to the agent (inspectable by tests; the E2E seam skips the agent). */
export let lastAppliedCaddyConfig: Record<string, unknown> | null = null;

/** Ids of the sites whose stored rules cannot be read (they are closed, see readSiteRules). */
export const unreadableRules = (db: Db = getDb()): string[] =>
	listSites(db)
		.filter((r) => readSiteRules(r) === null)
		.map((r) => r.id);

/**
 * An alert for each site that is closed because its rules cannot be read, ended when they can be
 * read again or the site is gone. Said each time the configuration is loaded, which is when such a
 * site closes.
 */
export function tellUnreadableRules(db: Db = getDb()): void {
	const ids = unreadableRules(db);
	try {
		for (const [id, r] of refusedSites) {
			if (ids.includes(id)) continue;
			fire(
				'site.rules',
				id,
				{
					severity: 'critical',
					title: say('site_refused', { site: id }),
					body: say('site_refused_body', { error: r.error })
				},
				{ db }
			);
		}
		for (const id of ids) {
			log.error({ site: id }, 'the rules of a site cannot be read: it answers 503');
			fire(
				'site.rules',
				id,
				{
					severity: 'critical',
					title: say('site_rules_unreadable', { site: id }),
					body: say('site_rules_unreadable_body')
				},
				{ db }
			);
		}
		resolveMissing(
			'site.rules',
			[...ids, ...refusedSites.keys()],
			(id) => say('site_rules_readable', { site: id }),
			{ db }
		);
	} catch (err) {
		log.warn({ err }, 'unreadable site rules not announced');
	}
}

/** What one message to the agent may hold of a config or of certificates (it takes 1 MiB). */
export const CADDY_PIECE = 200 * 1024;

/** `items` in groups whose sizes add up to no more than a piece (always at least one group). */
function batches<T>(items: readonly T[], size: (item: T) => number): T[][] {
	const out: T[][] = [];
	let now: T[] = [];
	let sum = 0;
	for (const item of items) {
		if (sum + size(item) > CADDY_PIECE && now.length > 0) {
			out.push(now);
			now = [];
			sum = 0;
		}
		now.push(item);
		sum += size(item);
	}
	return [...out, now];
}

/**
 * A config as a call's parameters: whole when it fits one message, else handed over in pieces
 * first. All sites are one config; past 1 MiB no site could be saved, switched off or removed any
 * more, and a container whose address changed kept its old one (audit 2026-12-23).
 */
export async function handOver(
	cfg: Record<string, unknown>,
	a: Pick<typeof agent, 'call'> = agent
): Promise<{ config: Record<string, unknown> } | { staged: string }> {
	const json = JSON.stringify(cfg);
	// characters, not bytes: a character is three bytes at most, and a piece stays under the limit
	if (json.length <= CADDY_PIECE) return { config: cfg };
	const id = randomBytes(8).toString('hex');
	for (let seq = 0; seq * CADDY_PIECE < json.length; seq++)
		await a.call(
			'caddy.config.part',
			{ id, seq, text: json.slice(seq * CADDY_PIECE, (seq + 1) * CADDY_PIECE) },
			{ timeoutMs: 30_000 }
		);
	return { staged: id };
}

/**
 * Sites Caddy refuses in the very form it once took (after an update of Caddy, or a restore onto
 * another version), by id: they answer 503 until they are changed, so that the other sites can
 * still be saved. One refused site used to fail every save of every site, with an error that read
 * as if the site being saved were at fault (audit 2026-12-23).
 */
const refusedSites = new Map<string, { hash: string; error: string }>();
export const refusedSiteIds = (): string[] => [...refusedSites.keys()];
export const resetRefusedSites = (): void => refusedSites.clear();
const siteHash = (s: CaddySite): string =>
	createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0, 24);
const isRefusal = (e: unknown): boolean =>
	e instanceof AgentError && e.code === 'bad_request' && e.message.includes('caddy rejected');

/**
 * Each site alone with the panel: the ones Caddy does not take, with its words. None when it does
 * not even take the panel without any site: the reason lies in what all sites share, and every one
 * of them would look refused.
 */
async function sitesCaddyRefuses(
	db: Db,
	panel: PanelSite,
	sites: CaddySite[],
	a: Pick<typeof agent, 'call'>
): Promise<{ id: string; error: string }[]> {
	const check = async (only: string) => {
		const cfg = buildCaddyConfig(db, panel, { only, sites });
		return a.call('caddy.config.check', await handOver(cfg, a), { timeoutMs: 90_000 });
	};
	const out: { id: string; error: string }[] = [];
	if (!(await check('')).ok) return out;
	for (const s of sites) {
		if (!s.enabled || s.closed) continue;
		const r = await check(s.id);
		if (!r.ok) out.push({ id: s.id, error: r.error ?? '' });
	}
	return out;
}

/**
 * Loads the config of all sites. When Caddy refuses it, the sites are tried one by one: a site
 * that is refused as it was last accepted is closed and told about, and the load goes on without
 * it; one that changed since is the change being saved, and the error names it.
 */
export async function loadSites(
	db: Db,
	panel: PanelSite,
	files: { name: string; cert: string; key: string }[],
	a: Pick<typeof agent, 'call'> = agent
): Promise<{ cfg: Record<string, unknown>; warnings: string[] }> {
	const sites = caddySites(db);
	const hashes = new Map(sites.map((s) => [s.id, siteHash(s)]));
	// a site that was changed or removed gets a new try
	for (const [id, r] of refusedSites) if (hashes.get(id) !== r.hash) refusedSites.delete(id);
	const accept = (): void => {
		const now = Object.fromEntries([...hashes].filter(([id]) => !refusedSites.has(id)));
		const before = getSetting('caddy_accepted', db) ?? {};
		for (const id of refusedSites.keys()) if (before[id]) now[id] = before[id];
		if (JSON.stringify(now) !== JSON.stringify(before)) setSetting('caddy_accepted', now, db);
	};
	const cfg = buildCaddyConfig(db, panel, { sites, closed: new Set(refusedSites.keys()) });
	try {
		const warnings = await sendCaddy(cfg, files, a);
		accept();
		return { cfg, warnings };
	} catch (err) {
		if (!isRefusal(err)) throw err;
		const bad = await sitesCaddyRefuses(db, panel, sites, a).catch(() => []);
		if (bad.length === 0) throw err;
		const accepted = getSetting('caddy_accepted', db) ?? {};
		const changed = bad.find((b) => accepted[b.id] !== hashes.get(b.id));
		if (changed) throw new AgentError('bad_request', `site "${changed.id}": ${changed.error}`);
		const closed = new Set([...refusedSites.keys(), ...bad.map((b) => b.id)]);
		const without = buildCaddyConfig(db, panel, { sites, closed });
		const warnings = await sendCaddy(without, files, a);
		// remembered only now that the load without them went through: one that failed all the same
		// was not about these sites, and they stayed closed after its reason was gone
		for (const b of bad) {
			refusedSites.set(b.id, { hash: hashes.get(b.id) ?? '', error: b.error.slice(0, 500) });
			log.error(
				{ site: b.id, error: b.error },
				'caddy refuses a site it took before: it answers 503'
			);
		}
		accept();
		return { cfg: without, warnings };
	}
}

/**
 * Hands a config and the certificate files it names to the agent, in the one order that leaves
 * Caddy able to start at every moment: the new files are written, the config is loaded and saved,
 * and only then the files no certificate needs any more are removed. They used to go first: a
 * load that was refused, or an agent that ended in between, left the saved config naming files
 * that were gone, and Caddy does not start with such a file (audit 2026-12-23).
 */
export async function sendCaddy(
	cfg: Record<string, unknown>,
	files: { name: string; cert: string; key: string }[],
	a: Pick<typeof agent, 'call'> = agent
): Promise<string[]> {
	// several messages where one would be too large: each holds a megabyte
	for (const batch of batches(files, (f) => f.cert.length + f.key.length + 200))
		await a.call('caddy.certs.sync', { files: batch, prune: false }, { timeoutMs: 30_000 });
	const r = await a.call('caddy.config.load', await handOver(cfg, a), { timeoutMs: 60_000 });
	// left for the next load when it fails: a file too many harms nothing
	await a
		.call('caddy.certs.prune', { keep: files.map((f) => f.name) }, { timeoutMs: 30_000 })
		.catch((err: unknown) => log.warn({ err }, 'certificate files no longer used not removed'));
	return r.warnings;
}

/** Regenerates and loads the whole Caddy config; throws the agent's message when Caddy rejects it. */
export async function applyCaddy(
	db: Db = getDb(),
	panel: PanelSite = panelSite(),
	opts: { vpn?: boolean } = {}
): Promise<string[]> {
	return caddyTurn(() => applyCaddyNow(db, panel, opts));
}

/**
 * Applies run one at a time: each writes the certificate files and then loads the config that
 * points at them. Two at once removed each other's files and Caddy refused the config.
 */
const caddyTurn = oneAtATime();

async function applyCaddyNow(db: Db, panel: PanelSite, opts: { vpn?: boolean }): Promise<string[]> {
	// a wildcard name a site just got starts its certificate; one that ran out is forgotten. Before
	// the config is made: the config and the files come from the same certificates then
	ensureWildcards(() => applyCaddy(db, panel), db);
	const files = keptCerts(db);
	lastAppliedCaddyConfig = buildCaddyConfig(db, panel);
	if (fake()) return [];
	const r = await loadSites(db, panel, files);
	lastAppliedCaddyConfig = r.cfg;
	if (r.warnings.length)
		log.warn({ warnings: r.warnings }, 'caddy accepted the config with warnings');
	tellUnreadableRules(db);
	// a name that is new here may be answered by Cloudflare: looked up beside the save, not in it
	void lookForProxies(db, { changedOnly: true }).catch((err: unknown) =>
		log.warn({ err }, 'the names of the server were not looked up')
	);
	// a site or app change can move a port that a VPN-only rule keeps closed
	if (opts.vpn !== false && (listRules(db).length || guardsMayStand()))
		// as a job: the site's save does not wait for the firewall, the job window shows the result
		await import('#lib/server/vpn/apply.js')
			.then((m) => m.startVpnApply(db))
			.catch((err: unknown) => log.warn({ err }, 'VPN guards not updated'));
	return r.warnings;
}

export type Served = {
	domain: string;
	owner: 'panel' | 'mail' | 'site';
	/** The site's name; null for the panel and the mail server. */
	site: string | null;
	tls: boolean;
};
/**
 * Every name this server answers under, and whose it is. The certificates page had a list of its
 * own without the mail server: its certificates stood there as unused, and "delete unused" took
 * them while they were served (audit 2026-12-26).
 */
export function served(db: Db = getDb(), panel: PanelSite = panelSite()): Served[] {
	const twin = panelTwin(panel.domain, panelRouting(db).canonical);
	const of = (owner: Served['owner'], names: string[], tls = true, site: string | null = null) =>
		names.map((domain) => ({ domain, owner, site, tls }));
	return [
		...of(
			'panel',
			[panel.domain, twin].filter((d) => d !== null && d !== undefined),
			panel.tls
		),
		...of('mail', mailHosts(db, true)),
		...listSites(db)
			.filter((r) => r.enabled)
			.flatMap((r) => of('site', parseDomains(r), r.tls === 'auto', r.name))
	];
}
export const servedNames = (db: Db = getDb(), panel: PanelSite = panelSite()): string[] =>
	served(db, panel).map((s) => s.domain);

/** The same look for a caller that loads the configuration itself afterwards (a form action). */
export async function lookAtNames(db: Db = getDb()): Promise<void> {
	if (!fake()) await lookForCloudflare(servedNames(db), db);
}

let lookedFor = '';
/** Looks repeated soon because a name got no answer; the half-hourly one goes on after them. */
const LOOK_AGAIN_MS = 60_000;
const LOOKS_AGAIN = 5;
let looksAgain = 0;

/**
 * Looks whether Cloudflare answers for one of the server's names, and loads Caddy's configuration
 * again when that changes whose word on the visitor counts (trusted-proxies.ts). `changedOnly`:
 * after a change of the sites, when the names are not the ones of the last look.
 */
export async function lookForProxies(
	db: Db = getDb(),
	{ changedOnly = false }: { changedOnly?: boolean } = {}
): Promise<void> {
	if (fake()) return;
	const names = servedNames(db);
	const key = names.join();
	if (changedOnly && key === lookedFor) return;
	lookedFor = key;
	const look = await lookForCloudflare(names, db);
	if (look.changed) await applyCaddy(db).catch((err: unknown) => caddyLater(err));
	if (!look.unanswered) looksAgain = 0;
	else if (looksAgain++ < LOOKS_AGAIN)
		setTimeout(
			() =>
				void lookForProxies(db).catch((err: unknown) =>
					log.warn({ err }, 'the names of the server were not looked up')
				),
			LOOK_AGAIN_MS
		).unref();
}

const BOOT_RETRY_MS = [2_000, 5_000, 10_000, 30_000, 60_000];

/**
 * Loads the configuration when the panel starts, so Caddy serves what the database says even when its
 * file was lost, replaced or written by another version. Caddy or the agent may still be starting:
 * a failure is tried again. Only in production: a development panel has another database.
 */
export async function applyCaddyOnBoot(
	apply: () => Promise<unknown> = applyCaddy,
	waits: readonly number[] = BOOT_RETRY_MS,
	what = 'caddy configuration'
): Promise<boolean> {
	for (const ms of waits) {
		await new Promise((r) => setTimeout(r, ms).unref());
		try {
			await apply();
			return true;
		} catch (err) {
			log.warn({ err, what }, 'not applied at start');
		}
	}
	return false;
}

/** The longest pause between two tries of the load at start. */
export const BOOT_RETRY_MAX_MS = 5 * 60_000;

/**
 * The load of Caddy's configuration at the panel's start, tried until it succeeds. It was given
 * up after five tries in two minutes: a Caddy or an agent that came later ran what its file said,
 * the database and Caddy stayed apart until somebody saved a site, and nobody was told (audit
 * 2026-12-23). After the first round one alert is open until a load succeeds; the pauses grow to
 * five minutes. `rounds` bounds the tries for tests.
 */
export async function keepCaddyLoaded(
	deps: {
		apply?: () => Promise<unknown>;
		waits?: readonly number[];
		maxMs?: number;
		rounds?: number;
		db?: Db;
	} = {}
): Promise<boolean> {
	const apply = deps.apply ?? (() => applyCaddy());
	const waits = deps.waits ?? BOOT_RETRY_MS;
	if (await applyCaddyOnBoot(apply, waits)) return true;
	const db = deps.db ?? getDb();
	let error = '';
	const tell = (): void => {
		try {
			fire(
				'caddy.behind',
				'config',
				{
					severity: 'critical',
					title: say('caddy_behind'),
					body: say('caddy_behind_body', { error })
				},
				{ db }
			);
		} catch (err) {
			log.warn({ err }, 'the configuration that is not loaded was not announced');
		}
	};
	let ms = waits.at(-1) ?? 60_000;
	for (let round = 0; deps.rounds === undefined || round < deps.rounds; round++) {
		try {
			await apply();
			resolve('caddy.behind', 'config', { title: say('caddy_caught_up') }, { db });
			return true;
		} catch (err) {
			error = err instanceof Error ? err.message.slice(0, 300) : String(err);
			if (round === 0) tell();
		}
		ms = Math.min(ms * 2, deps.maxMs ?? BOOT_RETRY_MAX_MS);
		await new Promise((r) => setTimeout(r, ms).unref());
	}
	return false;
}

let catchingUp: Promise<unknown> | null = null;
/**
 * After a load that failed although what it says is saved, and nothing would load it again: tried
 * until it succeeds, with one alert when that takes long. A panel that ends meanwhile loads it at
 * its next start (`keepCaddyLoaded`).
 */
export function caddyLater(
	err: unknown,
	apply: () => Promise<unknown> = () => applyCaddy(),
	waits?: readonly number[]
): void {
	log.warn({ err }, 'caddy did not take a change that is saved: tried again');
	catchingUp ??= keepCaddyLoaded({ apply, waits }).finally(() => (catchingUp = null));
}

/**
 * The VPN from the database when the panel starts: after a full restore or on a new server its
 * files are not there yet. Unchanged, the agent only syncs the devices and the link stays up.
 */
export const applyVpnOnBoot = (apply: () => Promise<unknown>): Promise<boolean> =>
	applyCaddyOnBoot(apply, BOOT_RETRY_MS, 'vpn');
