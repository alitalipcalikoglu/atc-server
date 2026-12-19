// Where store templates come from besides the panel itself: catalogs (an HTTPS JSON file, e.g. the
// raw `catalog.json` of a Git repository, optionally pinned to its SHA-256) and the admin's own
// templates written in the panel.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Db } from '#lib/server/db/index.js';
import { storeCatalog, storeTemplate } from '#lib/server/db/schema.js';
import { safeFetch } from '#lib/server/notify/safe-fetch.js';
import { composeServices } from '#lib/server/stacks.js';
import { templateSchema, type StoreCatalogView, type StoreTemplate } from '#lib/store.js';

export const CATALOG_MAX_BYTES = 2 * 1024 * 1024;
export const CATALOG_MAX_TEMPLATES = 200;
export const CATALOGS_MAX = 20;
export const OWN_TEMPLATES_MAX = 100;

export class SourceError extends Error {
	constructor(
		readonly code: 'fetch' | 'digest' | 'format' | 'exists' | 'limit' | 'not_found',
		message: string
	) {
		super(message);
	}
}

/** What a template needs beyond its schema: the web service is one of the compose services. */
export function templateProblem(t: StoreTemplate): string | null {
	const services = composeServices(t.compose);
	if (services.length === 0) return 'the compose file defines no services';
	if (t.web && !services.includes(t.web.service))
		return `web.service ${t.web.service} is not a compose service`;
	return null;
}

const catalogFile = z.object({
	name: z.string().trim().min(1).max(60),
	templates: z.array(z.unknown()).max(CATALOG_MAX_TEMPLATES)
});

/** The catalog's templates; ones that do not validate are left out and counted. */
export function parseCatalog(text: string): {
	name: string;
	templates: StoreTemplate[];
	skipped: number;
} {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		throw new SourceError('format', 'not JSON');
	}
	const file = catalogFile.safeParse(json);
	if (!file.success) throw new SourceError('format', 'expected { name, templates: [] }');
	const templates: StoreTemplate[] = [];
	const ids = new Set<string>();
	for (const raw of file.data.templates) {
		const t = templateSchema.safeParse(raw);
		if (!t.success || templateProblem(t.data) || ids.has(t.data.id)) continue;
		ids.add(t.data.id);
		templates.push(t.data);
	}
	return {
		name: file.data.name,
		templates,
		skipped: file.data.templates.length - templates.length
	};
}

export const sha256Hex = (text: string): string =>
	createHash('sha256').update(text, 'utf8').digest('hex');

const sameHex = (a: string, b: string): boolean =>
	a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** HTTPS only, public addresses only, no redirects, at most 2 MB. */
async function fetchText(url: string): Promise<string> {
	let res;
	try {
		res = await safeFetch(url, {
			method: 'GET',
			timeoutMs: 20_000,
			maxBytes: CATALOG_MAX_BYTES,
			headers: { accept: 'application/json' }
		});
	} catch (e) {
		throw new SourceError('fetch', e instanceof Error ? e.message : String(e));
	}
	if (res.status !== 200) throw new SourceError('fetch', `HTTP ${res.status}`);
	if (res.truncated) throw new SourceError('fetch', 'larger than 2 MB');
	return res.text;
}

/** The fetched file, checked against its pinned digest first. */
export function loadCatalog(text: string, sha256: string | null) {
	if (sha256 && !sameHex(sha256Hex(text), sha256.toLowerCase()))
		throw new SourceError('digest', 'the SHA-256 does not match');
	return parseCatalog(text);
}

export type CatalogRow = typeof storeCatalog.$inferSelect;

export function listCatalogs(db: Db = getDb()): CatalogRow[] {
	return db.select().from(storeCatalog).orderBy(storeCatalog.name).all();
}
export const getCatalog = (id: string, db: Db = getDb()): CatalogRow | undefined =>
	db.select().from(storeCatalog).where(eq(storeCatalog.id, id)).get();

export const catalogView = (r: CatalogRow): StoreCatalogView => ({
	id: r.id,
	name: r.name,
	url: r.url,
	sha256: r.sha256,
	templates: (JSON.parse(r.templates) as unknown[]).length,
	fetchedAt: r.fetchedAt,
	error: r.error
});

export async function addCatalog(
	url: string,
	sha256: string | null,
	db: Db = getDb(),
	get: (url: string) => Promise<string> = fetchText
): Promise<{ row: CatalogRow; skipped: number }> {
	const rows = listCatalogs(db);
	if (rows.some((r) => r.url === url)) throw new SourceError('exists', 'catalog exists');
	if (rows.length >= CATALOGS_MAX) throw new SourceError('limit', 'too many catalogs');
	const got = loadCatalog(await get(url), sha256);
	const now = new Date().toISOString();
	const row: CatalogRow = {
		id: randomUUID(),
		name: got.name,
		url,
		sha256: sha256?.toLowerCase() ?? null,
		templates: JSON.stringify(got.templates),
		fetchedAt: now,
		error: null,
		createdAt: now
	};
	db.insert(storeCatalog).values(row).run();
	return { row, skipped: got.skipped };
}

/** Fetches again; on failure the templates fetched last stay and the error is shown. */
export async function refreshCatalog(
	row: CatalogRow,
	db: Db = getDb(),
	get: (url: string) => Promise<string> = fetchText
): Promise<{ templates: number; skipped: number }> {
	try {
		const got = loadCatalog(await get(row.url), row.sha256);
		db.update(storeCatalog)
			.set({
				name: got.name,
				templates: JSON.stringify(got.templates),
				fetchedAt: new Date().toISOString(),
				error: null
			})
			.where(eq(storeCatalog.id, row.id))
			.run();
		return { templates: got.templates.length, skipped: got.skipped };
	} catch (e) {
		const error = e instanceof Error ? e.message : String(e);
		db.update(storeCatalog).set({ error }).where(eq(storeCatalog.id, row.id)).run();
		throw e;
	}
}

export function removeCatalog(id: string, db: Db = getDb()): void {
	db.delete(storeCatalog).where(eq(storeCatalog.id, id)).run();
}

// ---- own templates -----------------------------------------------------------------------------

export type OwnTemplateRow = typeof storeTemplate.$inferSelect;

export function listOwnTemplates(
	db: Db = getDb()
): { row: OwnTemplateRow; template: StoreTemplate }[] {
	return db
		.select()
		.from(storeTemplate)
		.orderBy(storeTemplate.id)
		.all()
		.flatMap((row) => {
			const t = templateSchema.safeParse(JSON.parse(row.template));
			return t.success ? [{ row, template: t.data }] : [];
		});
}

export const getOwnTemplate = (id: string, db: Db = getDb()): OwnTemplateRow | undefined =>
	db.select().from(storeTemplate).where(eq(storeTemplate.id, id)).get();

/** `previousId` is the template being edited (its id may change); without it a new one. */
export function saveOwnTemplate(
	t: StoreTemplate,
	previousId: string | null,
	db: Db = getDb()
): void {
	const clash = getOwnTemplate(t.id, db);
	if (clash && t.id !== previousId) throw new SourceError('exists', `template ${t.id} exists`);
	const now = new Date().toISOString();
	db.transaction((tx) => {
		if (previousId) {
			const old = getOwnTemplate(previousId, tx as unknown as Db);
			if (!old) throw new SourceError('not_found', 'template not found');
			tx.delete(storeTemplate).where(eq(storeTemplate.id, previousId)).run();
			tx.insert(storeTemplate)
				.values({ id: t.id, template: JSON.stringify(t), createdAt: old.createdAt, updatedAt: now })
				.run();
		} else {
			if (tx.select().from(storeTemplate).all().length >= OWN_TEMPLATES_MAX)
				throw new SourceError('limit', 'too many templates');
			tx.insert(storeTemplate)
				.values({ id: t.id, template: JSON.stringify(t), createdAt: now, updatedAt: now })
				.run();
		}
	});
}

export function removeOwnTemplate(id: string, db: Db = getDb()): void {
	db.delete(storeTemplate).where(eq(storeTemplate.id, id)).run();
}
