// The panel's own records out of an opened backup: settings, GitHub accounts, notification channels,
// uptime checks, scheduled tasks, the VPN, the DNS provider and own store templates. Users,
// passwords, sessions and API keys are never touched, so nobody can lock themselves out and no
// revoked key works again. History (samples, runs, logs) stays the one of this server: records are
// written over in place, never deleted and made again (that would delete their history with them).
import { count, eq, inArray, notInArray } from 'drizzle-orm';
import { PANEL_PARTS, type PanelPart } from '#lib/restore.js';
import type { PartTable } from '#lib/server/backup/panel-part.js';
import { PARTS } from '#lib/server/backup/restore-panel-parts.js';
import { restoreMail } from '#lib/server/mail/mail-restore.js';
import type { Db, DbOrTx } from '#lib/server/db/index.js';
import { mailAccount, mailAlias, mailDomain, setting } from '#lib/server/db/schema.js';
import { changedSince, mergeBack, rowHashes, type Hashes } from '#lib/server/backup/undo-merge.js';
import { log } from '#lib/server/log.js';
import { lacks, type RestoreContext } from '#lib/server/backup/restore-context.js';
import { getSetting } from '#lib/server/settings.js';

/** How many records of the part there are, as the page counts them. */
export function panelPartSize(part: PanelPart, db: Db): number {
	const { tables, counted = 1, countedSettings = [] } = PARTS[part];
	const rows = tables
		.slice(0, counted)
		.reduce((n, { table }) => n + (db.select({ n: count() }).from(table).get()?.n ?? 0), 0);
	return rows + countedSettings.filter((k) => getSetting(k, db) != null).length;
}

const isPanelPart = (part: string): part is PanelPart =>
	(PANEL_PARTS as readonly string[]).includes(part);
/** What a part is about to change, as it is now: its rows and settings. */
export type PartSnapshot = {
	tables: (PartTable & { rows: Record<string, unknown>[] })[];
	settings: (typeof setting.$inferSelect)[];
	keys: readonly string[];
};
export function snapshotPart(part: PanelPart, db: DbOrTx): PartSnapshot {
	const { tables, settings: keys } = PARTS[part];
	return {
		tables: tables.map((of) => ({ ...of, rows: db.select().from(of.table).all() })),
		settings: keys.length
			? db
					.select()
					.from(setting)
					.where(inArray(setting.key, [...keys]))
					.all()
			: [],
		keys
	};
}
/**
 * Puts the rows and settings back as they were. Rows the restore added go; the others are written
 * over in place (never deleted and inserted again), so what hangs on them (history) stays.
 */
function putBack(snap: PartSnapshot, db: Db): void {
	db.transaction((tx) => {
		const t = tx;
		for (const { table, key, rows } of snap.tables) {
			const ids = rows.map((r) => r[key.name] as string);
			t.delete(table)
				.where(ids.length ? notInArray(key, ids) : undefined)
				.run();
			for (const row of rows)
				t.insert(table)
					.values(row as never)
					.onConflictDoUpdate({ target: key, set: row })
					.run();
		}
		if (snap.keys.length) {
			t.delete(setting)
				.where(inArray(setting.key, [...snap.keys]))
				.run();
			for (const row of snap.settings) t.insert(setting).values(row).run();
		}
	});
}

/**
 * The journal's step: the rows and settings of a part as they were before (`tables` in the part's
 * order), put back, and the server made to follow them. Run by a failed restore and, from the
 * journal, by the start after a restore the panel's end cut short.
 */
export async function putPartBack(
	part: string,
	tables: readonly Record<string, unknown>[][],
	settings: readonly Record<string, unknown>[],
	db: Db
): Promise<void> {
	if (!isPanelPart(part)) throw new Error(`${part}: not a part of the panel`);
	putBack(
		{
			tables: PARTS[part].tables.map((of, i) => ({ ...of, rows: tables[i] ?? [] })),
			settings: settings as PartSnapshot['settings'],
			keys: PARTS[part].settings
		},
		db
	);
	await applyPart(part, db);
}

/** What the records stand for on the server follows them; `emit` hears what did not. */
async function applyPart(
	part: PanelPart,
	db: Db,
	emit: (line: string) => void = (line) => log.warn({ part }, line)
): Promise<void> {
	await PARTS[part].follow?.(db, emit);
}

/**
 * Records of the same id are written over in place, the others stay: history that hangs on a
 * record (uptime samples, task runs, deliveries of a channel) is kept. All or nothing: when the
 * server cannot follow (the VPN, Caddy or systemd refuse the new state), the records are put back
 * as they were and the old state is applied again.
 */
export async function restorePanelPart(ctx: RestoreContext, part: PanelPart): Promise<void> {
	const { archive, db } = ctx;
	const sshPorts = (await PARTS[part].sshPorts?.(ctx.a)) ?? [];
	const left = db.transaction((tx) => {
		const t = tx;
		const before = snapshotPart(part, t);
		const left = PARTS[part].copy(archive, t, sshPorts);
		// a failure from here on (here or in a later step) puts these records back and the server
		// with them. Written in the same transaction as the records: after a power cut both are there
		// or neither is
		writeUndo(ctx, part, before, t);
		return left;
	});
	await ctx.undo.saved();
	await applyPart(part, db, ctx.emit);
	for (const what of left ?? []) lacks(ctx, what);
}

const writeUndo = (ctx: RestoreContext, part: PanelPart, before: PartSnapshot, t: DbOrTx): void => {
	const { rows, changed } = written(before, snapshotPart(part, t));
	ctx.undo.write(`records of ${part}`, { op: 'panel', part, rows, changed });
};

/** The rows and settings a restore wrote, each with what it was before (null: it added it). */
type Written = {
	table: number;
	key: string;
	before: Record<string, unknown> | null;
	wrote?: Hashes | null;
};
function written(
	before: PartSnapshot,
	after: PartSnapshot
): {
	rows: Written[];
	changed: { key: string; before: Record<string, unknown> | null; wrote: Hashes | null }[];
} {
	const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
	const rows = before.tables.flatMap(({ key: { name: key }, rows: old }, i) => {
		const was = new Map(old.map((r) => [String(r[key]), r]));
		const now = new Map(after.tables[i].rows.map((r) => [String(r[key]), r]));
		return [
			...[...now].flatMap(([k, r]) => {
				const prev = was.get(k);
				return prev && same(prev, r)
					? []
					: [{ table: i, key: k, before: prev ?? null, wrote: rowHashes(r) }];
			}),
			...[...was].flatMap(([k, r]) =>
				now.has(k) ? [] : [{ table: i, key: k, before: r, wrote: null }]
			)
		];
	});
	const was = new Map(before.settings.map((r) => [r.key, r]));
	const now = new Map(after.settings.map((r) => [r.key, r]));
	const changed = [...new Set([...was.keys(), ...now.keys()])].flatMap((k) =>
		same(was.get(k), now.get(k))
			? []
			: [
					{
						key: k,
						before: was.get(k) ?? null,
						wrote: now.has(k) ? rowHashes(now.get(k)!) : null
					}
				]
	);
	return { rows, changed };
}

/**
 * The journal's step: the rows and settings a restore of a part wrote put back as they were (one
 * it added goes), and the server made to follow them. Records nobody restored (another admin's,
 * added meanwhile) are left as they are.
 */
export async function putRowsBack(
	part: string,
	rows: readonly Written[],
	changed: readonly {
		key: string;
		before: Record<string, unknown> | null;
		wrote?: Hashes | null;
	}[],
	db: Db
): Promise<string[]> {
	if (!isPanelPart(part)) throw new Error(`${part}: not a part of the panel`);
	const { tables } = PARTS[part];
	const kept = db.transaction((tx) => {
		const t = tx;
		const kept: string[] = [];
		// what the restore added goes last, and what hangs on a record before the record
		const inTurn = [
			...rows.filter((r) => r.before),
			...rows.filter((r) => !r.before).sort((a, b) => b.table - a.table)
		];
		for (const r of inTurn) {
			const of = tables[r.table];
			if (!of) continue;
			const { table, key } = of;
			// a column another admin changed since the restore keeps the newer value, and a
			// record the restore added stays when it was changed since
			const there = t.select().from(table).where(eq(key, r.key)).get() as
				Record<string, unknown> | undefined;
			if (!r.before) {
				const changed = there && r.wrote ? changedSince(there, r.wrote) : [];
				if (changed.length || (table === mailDomain && usedDomain(r.key, t))) kept.push(r.key);
				else t.delete(table).where(eq(key, r.key)).run();
				continue;
			}
			const back = mergeBack(r.before, there, r.wrote);
			kept.push(...back.kept.map((c) => `${r.key}.${c}`));
			// written over in place, never deleted and made again: what hangs on a record (task runs,
			// uptime samples) would go with it
			t.insert(table)
				.values(back.row as never)
				.onConflictDoUpdate({ target: key, set: back.row })
				.run();
		}
		for (const c of changed) {
			const there = t.select().from(setting).where(eq(setting.key, c.key)).get();
			if (!c.before) {
				if (there && c.wrote && changedSince(there, c.wrote).length) kept.push(c.key);
				else t.delete(setting).where(eq(setting.key, c.key)).run();
				continue;
			}
			const back = mergeBack(c.before, there, c.wrote);
			kept.push(...back.kept.map((col) => `${c.key}.${col}`));
			t.insert(setting)
				.values(back.row as typeof setting.$inferInsert)
				.onConflictDoUpdate({ target: setting.key, set: back.row })
				.run();
		}
		return kept;
	});
	await applyPart(part, db);
	return kept;
}

const usedDomain = (domain: string, t: DbOrTx): boolean =>
	[mailAccount, mailAlias].some((x) => t.select().from(x).where(eq(x.domain, domain)).get());

/** With the stack of the mail server: what the panel knows of it. The caller awaits `undo.saved()`. */
export function putMailRecords(ctx: RestoreContext): void {
	const left = ctx.db.transaction((t) => {
		const before = snapshotPart('mail', t);
		const left = restoreMail(ctx.archive, t, true);
		writeUndo(ctx, 'mail', before, t);
		return left;
	});
	for (const what of left) lacks(ctx, what);
}
