// Caddy sites: rows in the `site` table, rendered into one Caddy config and loaded atomically through
// the agent. The panel's own route comes from ORIGIN. Pure helpers are exported for tests.
import { revisionOf } from '#lib/server/platform/revision.js';
import { CONTAINER_REF } from '#lib/docker.js';
import { slugify } from '#lib/server/platform/slug.js';
import {
	asciiDomain,
	domainSchema,
	isUpstream,
	readableDomain
} from '#lib/server/caddy/site-schema.js';
import { filterMissing } from '#lib/server/caddy/filter.js';
import { holdsBack } from '#lib/server/caddy/shield.js';
import { leadsToPanel, thisPanel } from '#lib/server/caddy/panel-target.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { app, site } from '#lib/server/db/schema.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { getSite, listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { readSiteRules } from '#lib/server/sites/site-rules.js';
import { changeRule, removeRule } from '#lib/server/vpn/store.js';
import { type SiteView, upstreamVerifiedByDefault } from '#lib/sites.js';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

export const SITES_DIR = '/srv/sites';

export const slugSchema = z
	.string()
	.trim()
	.toLowerCase()
	.regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'slug');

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

export { getSite };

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

/** The revision of the settings form of a site. */
export const siteRevision = (r: SiteRow): string =>
	revisionOf([
		r.name,
		r.domains,
		r.kind,
		r.upstream,
		r.appId,
		r.container,
		r.containerPort,
		r.tls,
		r.spa,
		r.upstreamVerify
	]);

/** A row as the pages show it. */
export function siteView(r: SiteRow, appName = ''): SiteView {
	const rules = readSiteRules(r);
	return {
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
		revision: siteRevision(r),
		unreachable: r.kind === 'container' && !r.upstream,
		closed: rules === null,
		unguarded: filterMissing() && holdsBack(rules)
	};
}
