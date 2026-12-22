// Caddy sites: rows in the `site` table, rendered into one Caddy config and loaded atomically through
// the agent. The panel's own route comes from ORIGIN. Pure helpers are exported for tests.
import { fake } from '#lib/server/fake.js';
import { oneAtATime } from '#lib/server/one-at-a-time.js';
import { listRules, removeRule } from '#lib/server/vpn/store.js';
import { panelAccess, siteAccess, type SiteAccess } from '#lib/server/vpn/caddy.js';
import { certFilesForCaddy, ensureWildcards } from '#lib/server/dns/wildcard.js';
import { uploadedFor, uploadedForCaddy } from '#lib/server/uploaded-certs.js';
import { trustedRanges } from '#lib/server/trusted-proxies.js';
import { panelRouting, panelTwin } from '#lib/server/panel-routing.js';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { APP_TARGET, siteRules } from '#lib/server/site-rules.js';
import {
	generateCaddyConfig,
	UPSTREAM,
	domainSchema,
	type LoadedCert,
	type PanelSite,
	type Site as CaddySite
} from '#lib/server/caddy/config.js';
import { config } from '#lib/server/config.js';
import { proxyToken } from '../../../server/client-address.mjs';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, site } from '#lib/server/db/schema.js';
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
				.map((d) => d.trim().toLowerCase())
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
			.pipe(z.string().regex(UPSTREAM, 'upstream'))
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

export function listSites(db: Db = getDb()): SiteRow[] {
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
		tls: u.protocol === 'https:'
	};
}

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
 * still what the failed action wrote (`written`; undefined after a delete): a change saved while
 * Caddy was busy is not undone. Whether it was put back.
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

export function deleteSite(id: string, db: Db = getDb()): void {
	removeRule('site', id, db);
	db.delete(site).where(eq(site.id, id)).run();
}

/** A row as the pages show it. */
export const siteView = (r: SiteRow, appName = ''): SiteView => ({
	id: r.id,
	name: r.name,
	domains: parseDomains(r),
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
	unreachable: r.kind === 'container' && !r.upstream
});

/** Rows -> generator input; app sites proxy to 127.0.0.1:<app port> and drop out when the app is gone. */
export function toCaddySites(
	rows: SiteRow[],
	apps: Pick<typeof app.$inferSelect, 'id' | 'port'>[],
	access: (r: SiteRow) => SiteAccess = () => ({ vpn: null, ownCert: false })
): CaddySite[] {
	const ports = new Map(apps.map((a) => [a.id, a.port]));
	// a public site carries no VPN fields at all
	const vpnOf = (r: SiteRow): Partial<SiteAccess> => {
		const a = access(r);
		return a.vpn === null ? {} : { vpn: a.vpn, ...(a.ownCert ? { ownCert: true } : {}) };
	};
	const rulesOf = (r: SiteRow): Pick<CaddySite, 'rules' | 'paths'> => {
		if (!r.rules) return {};
		const rules = siteRules(r);
		const paths = rules.paths.map(({ path, to, strip }) => {
			const id = APP_TARGET.exec(to)?.[1];
			if (!id) return { path, strip, upstream: to };
			const port = ports.get(id);
			// an app open to the VPN only stays so behind a path of a public site
			const { vpn } = access({ ...r, id: '', kind: 'app', appId: id });
			return {
				path,
				strip,
				...(port ? { upstream: `127.0.0.1:${port}` } : {}),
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
				upstream: r.upstream,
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
				upstream: r.upstream ?? undefined,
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
				upstream: `127.0.0.1:${ports.get(r.appId)}`,
				tls: r.tls,
				spa: false,
				enabled: r.enabled,
				...rulesOf(r),
				...vpnOf(r)
			});
	}
	return out;
}

export function buildCaddyConfig(
	db: Db = getDb(),
	panel: PanelSite = panelSite()
): Record<string, unknown> {
	const apps = db.select({ id: app.id, port: app.port }).from(app).all();
	const routing = panelRouting(db);
	return generateCaddyConfig(
		{
			...panel,
			vpn: panelAccess(db),
			proxyToken: proxyToken(config.APP_KEY),
			twin: panel.twin === undefined ? panelTwin(panel.domain, routing.canonical) : panel.twin,
			https: panel.https ?? routing.https
		},
		toCaddySites(listSites(db), apps, siteAccess(db)),
		loadedCerts(db),
		{ trusted: trustedRanges(db), uploaded: uploadedFor(db) }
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
	const cfg = buildCaddyConfig(db, panel);
	lastAppliedCaddyConfig = cfg;
	// a wildcard name a site just got (or lost) starts (or drops) its certificate
	ensureWildcards(() => applyCaddy(db, panel), db);
	if (fake()) return [];
	// the files the config points at must be there first: Caddy refuses a config with a missing one
	await agent.call('caddy.certs.sync', { files: keptCerts(db) }, { timeoutMs: 30_000 });
	const r = await agent.call('caddy.config.load', { config: cfg }, { timeoutMs: 60_000 });
	if (r.warnings.length)
		log.warn({ warnings: r.warnings }, 'caddy accepted the config with warnings');
	// a site or app change can move a port that a VPN-only rule keeps closed
	if (opts.vpn !== false && listRules(db).length)
		// as a job: the site's save does not wait for the firewall, the job window shows the result
		await import('#lib/server/vpn/apply.js')
			.then((m) => m.startVpnApply(db))
			.catch((err: unknown) => log.warn({ err }, 'VPN guards not updated'));
	return r.warnings;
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

/**
 * The VPN from the database when the panel starts: after a full restore or on a new server its
 * files are not there yet. Unchanged, the agent only syncs the devices and the link stays up.
 */
export const applyVpnOnBoot = (apply: () => Promise<unknown>): Promise<boolean> =>
	applyCaddyOnBoot(apply, BOOT_RETRY_MS, 'vpn');
