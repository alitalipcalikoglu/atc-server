// Reading the audit log: filters from the URL, one page at a time, and the whole filtered list as CSV.
import { and, count, desc, eq, gte, like, lt, not, or, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { dateTimePrefs } from '#lib/datetime-prefs.svelte.js';
import { dayStart } from '#lib/datetime.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { auditLog } from '#lib/server/db/schema.js';
import {
	AUDIT_AREA_IDS,
	AUDIT_AREAS,
	AUDIT_FAILED_SUFFIXES,
	AUDIT_PAGE_SIZE,
	AUDIT_RESULTS,
	auditArea,
	auditFailed,
	type AuditRow
} from '#lib/audit.js';

/** The CSV export stops here; a filter narrows a larger log. */
export const AUDIT_EXPORT_MAX = 100_000;

const day = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.optional()
	.catch(undefined);

/** Filters as the URL carries them; anything malformed is dropped rather than refused. */
export const auditFilter = z.object({
	area: z.enum(AUDIT_AREA_IDS).optional().catch(undefined),
	actor: z.string().trim().max(64).optional().catch(undefined),
	result: z.enum(AUDIT_RESULTS).optional().catch(undefined),
	q: z.string().trim().max(100).optional().catch(undefined),
	from: day,
	to: day,
	page: z.coerce.number().int().min(1).max(100_000).catch(1)
});
export type AuditFilter = z.infer<typeof auditFilter>;

export function parseAuditFilter(params: URLSearchParams): AuditFilter {
	const pick = (k: string) => params.get(k) || undefined;
	return auditFilter.parse({
		area: pick('area'),
		actor: pick('actor'),
		result: pick('result'),
		q: pick('q'),
		from: pick('from'),
		to: pick('to'),
		page: pick('page') ?? 1
	});
}

/** `%` and `_` typed into the search box match themselves. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const likeAny = (column: SQLiteColumn, text: string) =>
	sql`${column} like ${`%${escapeLike(text)}%`} escape '\\'`;

function where(f: AuditFilter): SQL | undefined {
	const parts: (SQL | undefined)[] = [];
	const prefixes = (list: readonly string[]) =>
		or(...list.map((p) => like(auditLog.action, `${p}.%`)));
	if (f.area === 'other') parts.push(not(prefixes(Object.values(AUDIT_AREAS).flat())!));
	else if (f.area) parts.push(prefixes(AUDIT_AREAS[f.area]));
	if (f.actor) parts.push(eq(auditLog.actor, f.actor));
	const failed = or(...AUDIT_FAILED_SUFFIXES.map((s) => like(auditLog.action, `%.${s}`)))!;
	if (f.result === 'failed') parts.push(failed);
	else if (f.result === 'ok') parts.push(not(failed));
	if (f.q)
		parts.push(
			or(likeAny(auditLog.action, f.q), likeAny(auditLog.target, f.q), likeAny(auditLog.ip, f.q))
		);
	if (f.from) parts.push(gte(auditLog.at, startOf(f.from)));
	if (f.to) parts.push(lt(auditLog.at, startOf(nextDay(f.to))));
	return and(...parts.filter((p): p is SQL => p !== undefined));
}

/** A day is a day of the clock the list shows its times in. */
const startOf = (day: string): string => dayStart(day, dateTimePrefs().zone).toISOString();
const nextDay = (d: string): string =>
	new Date(Date.parse(`${d}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

const toRow = (r: typeof auditLog.$inferSelect): AuditRow => ({
	id: r.id,
	at: r.at,
	actor: r.actor,
	action: r.action,
	area: auditArea(r.action),
	failed: auditFailed(r.action),
	target: r.target,
	detail: r.detail,
	ip: r.ip
});

/** One page of matching records, newest first, with the number of matches. */
export function listAudit(
	f: AuditFilter,
	db: Db = getDb()
): { rows: AuditRow[]; total: number; page: number; pages: number } {
	const w = where(f);
	const total = db.select({ n: count() }).from(auditLog).where(w).get()?.n ?? 0;
	const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
	const page = Math.min(f.page, pages);
	const rows = db
		.select()
		.from(auditLog)
		.where(w)
		.orderBy(desc(auditLog.at), desc(auditLog.id))
		.limit(AUDIT_PAGE_SIZE)
		.offset((page - 1) * AUDIT_PAGE_SIZE)
		.all()
		.map(toRow);
	return { rows, total, page, pages };
}

/** Everyone who appears in the log, for the person filter. */
export const auditActors = (db: Db = getDb()): string[] =>
	db
		.selectDistinct({ actor: auditLog.actor })
		.from(auditLog)
		.orderBy(auditLog.actor)
		.all()
		.map((r) => r.actor);

/** RFC 4180 field; a leading =, +, - or @ is defused so a spreadsheet does not run it as a formula. */
export function csvField(value: string | number | null): string {
	let s = value === null ? '' : String(value);
	if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
	return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows read from the log at a time for the export. */
export const AUDIT_EXPORT_PAGE = 2000;

/**
 * The export in pieces: the header, then `pageSize` rows at a time, each page read from where the
 * last one ended. Before: a hundred thousand rows were read and joined into one string in one go,
 * which held the panel still for as long as it took.
 */
export function* auditCsvPages(
	f: AuditFilter,
	db: Db = getDb(),
	pageSize = AUDIT_EXPORT_PAGE
): Generator<string> {
	yield ['time', 'actor', 'action', 'target', 'ip', 'detail'].join(',') + '\r\n';
	const w = where(f);
	let last: { at: string; id: number } | null = null;
	for (let sent = 0; sent < AUDIT_EXPORT_MAX;) {
		const after: SQL | undefined = last
			? or(lt(auditLog.at, last.at), and(eq(auditLog.at, last.at), lt(auditLog.id, last.id)))
			: undefined;
		const rows = db
			.select()
			.from(auditLog)
			.where(and(w, after))
			.orderBy(desc(auditLog.at), desc(auditLog.id))
			.limit(Math.min(pageSize, AUDIT_EXPORT_MAX - sent))
			.all();
		if (rows.length === 0) return;
		yield rows
			.map(
				(r) => [r.at, r.actor, r.action, r.target, r.ip, r.detail].map(csvField).join(',') + '\r\n'
			)
			.join('');
		sent += rows.length;
		last = rows[rows.length - 1]!;
		if (rows.length < pageSize) return;
	}
}

export const auditCsv = (f: AuditFilter, db: Db = getDb()): string =>
	[...auditCsvPages(f, db)].join('');

/** The export as a download: a page is read when the browser has taken the one before. */
export function auditCsvStream(f: AuditFilter, db: Db = getDb()): ReadableStream<Uint8Array> {
	const pages = auditCsvPages(f, db);
	const text = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		pull(ctrl) {
			const next = pages.next();
			if (next.done) ctrl.close();
			else ctrl.enqueue(text.encode(next.value));
		},
		cancel() {
			pages.return(undefined);
		}
	});
}
