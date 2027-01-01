// Sends every line of the audit log to a log server elsewhere, so that whoever takes this server
// over cannot take back what was written before. The lines are read from the log itself, in order,
// after the last one that went out: a log server that is away for a day gets the day when it is back.
// Two ways: syslog (RFC 5424 over TLS, or over plain TCP inside a private network) and a list of
// JSON objects by HTTPS. A line can come twice (its answer was lost), never out of order.
import { connect as connectTcp, type Socket } from 'node:net';
import { hostname } from 'node:os';
import { ownIdentity } from '#lib/server/platform/own-identity.js';
import { createHash, randomUUID } from 'node:crypto';
import { connect as connectTls } from 'node:tls';
import { and, asc, count, gt, lte, max } from 'drizzle-orm';
import { auditFailed } from '#lib/audit.js';
import type { AuditExportView } from '#lib/audit-export.js';
import { decryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { auditLog } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { deleteSetting, getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';
import { errMessage } from '#lib/shared/error-message.js';
import { onAudit } from './audit.js';
import { checkTarget, safeFetch } from './safe-fetch.js';

export type AuditExport = SettingValue<'audit_export'>;
type Line = typeof auditLog.$inferSelect;

/** Lines of one message or connection. */
const BATCH = 200;
/** A detail longer than this is cut: log servers refuse or split long lines. */
const DETAIL_MAX = 6000;
const TIMEOUT_MS = 15_000;
/** Lines that come together go out together. */
const SOON_MS = 1500;
/** The log server is away for this long before anybody is told. */
export const TELL_AFTER_MS = 15 * 60_000;

/**
 * The number of a line starts over with an older database put back, and two servers can have one
 * name: `serverId` tells the servers apart, `uid` the lines. A line sent twice has the same `uid`.
 */
const uid = (l: Line, serverId: string): string =>
	createHash('sha256')
		.update(JSON.stringify([serverId, l.id, l.at, l.actor, l.action, l.target, l.detail, l.ip]))
		.digest('hex')
		.slice(0, 32);
const asJson = (l: Line, serverId: string) => ({
	id: l.id,
	uid: uid(l, serverId),
	at: l.at,
	server: hostname(),
	serverId,
	actor: l.actor,
	action: l.action,
	target: l.target,
	detail: l.detail && l.detail.length > DETAIL_MAX ? `${l.detail.slice(0, DETAIL_MAX)}…` : l.detail,
	ip: l.ip,
	failed: auditFailed(l.action)
});
/** Facility 13 (log audit); warning for what failed, else informational. */
export function syslogLine(l: Line, serverId: string): string {
	const priority = 13 * 8 + (auditFailed(l.action) ? 4 : 6);
	const host =
		hostname()
			.replace(/[^\x21-\x7e]/g, '')
			.slice(0, 255) || '-';
	// (the mark in front says that the text is UTF-8)
	const text = `<${priority}>1 ${l.at} ${host} atc-server - audit - \ufeff${JSON.stringify(asJson(l, serverId))}`;
	// counted, not ended by a line break: RFC 5425, and RFC 6587 for plain TCP
	return `${Buffer.byteLength(text)} ${text}`;
}

/** Writes everything and closes; settles only when the other side took it and closed as well. */
function writeAll(open: () => Socket, data: string): Promise<void> {
	return new Promise((done, failed) => {
		const socket = open();
		const ready = 'encrypted' in socket ? 'secureConnect' : 'connect';
		socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('the log server did not answer')));
		socket.once(ready, () => socket.end(data));
		socket.on('error', failed);
		socket.on('close', (broken) => {
			if (!broken) done();
		});
		// what it says is of no interest, but unread it would never close
		socket.resume();
	});
}

async function bySyslog(x: AuditExport, lines: Line[], serverId: string): Promise<void> {
	const at = x.host.includes(':') ? `[${x.host}]` : x.host;
	const { addresses } = await checkTarget(
		`${x.tls ? 'https' : 'http'}://${at}:${x.port}`,
		{ allowPrivate: x.allowPrivate, allowHttp: 'private' },
		TIMEOUT_MS
	);
	const to = { host: addresses[0], port: x.port };
	const open = (): Socket =>
		x.tls
			? connectTls({
					...to,
					// an address has no name to ask for; its certificate is checked against the address
					...(addresses[0] === x.host ? {} : { servername: x.host }),
					...(x.ca ? { ca: x.ca } : {})
				})
			: connectTcp(to);
	await writeAll(open, lines.map((l) => syslogLine(l, serverId)).join(''));
}
async function byHttps(x: AuditExport, lines: Line[], serverId: string): Promise<void> {
	const res = await safeFetch(
		x.url,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json; charset=utf-8',
				...(x.tokenEnc ? { authorization: `Bearer ${decryptSecret(x.tokenEnc)}` } : {})
			},
			body: JSON.stringify(lines.map((l) => asJson(l, serverId))),
			timeoutMs: TIMEOUT_MS
		},
		{ allowPrivate: x.allowPrivate, allowHttp: x.allowPrivate && 'private' }
	);
	if (res.status < 200 || res.status > 299) throw new Error(`HTTP ${res.status}`);
}
const deliver = (x: AuditExport, lines: Line[], db: Db): Promise<void> =>
	(x.kind === 'syslog' ? bySyslog : byHttps)(x, lines, ownIdentity(db).id);

const lastId = (db: DbOrTx): number =>
	db
		.select({ id: max(auditLog.id) })
		.from(auditLog)
		.get()?.id ?? 0;

/** The target was changed or taken away while this one was tried. */
export class ExportChangedError extends Error {}
/** Where the lines go: another token or authority is still the same place. */
const place = (x: AuditExport): string =>
	JSON.stringify(x.kind === 'syslog' ? [x.kind, x.host, x.port] : [x.kind, x.url]);

/** Stores the target; `at`: when a line reached it, null when none was sent to it from here. */
export function putExport(x: AuditExport, db: DbOrTx, at: string | null = null): void {
	const now = getSetting('audit_export', db);
	const state = getSetting('audit_export_state', db);
	const same = now && state && place(now) === place(x);
	setSetting('audit_export', { ...x, rev: randomUUID() }, db);
	setSetting('audit_export_turn', (getSetting('audit_export_turn', db) ?? 0) + 1, db);
	setSetting(
		'audit_export_state',
		{ ...(same ? state : { sent: lastId(db) }), at, error: null, since: null },
		db
	);
}

/**
 * Stores the target after one line reached it. A new place gets what is written from now on; at the
 * same one (another token, another authority) the sending goes on after the last line that arrived,
 * with what was lost still counted. The try takes seconds: a stop or another save meanwhile holds.
 */
export async function startExport(x: AuditExport, actor: string, db: Db = getDb()): Promise<void> {
	const at = new Date().toISOString();
	const before = getSetting('audit_export_turn', db) ?? 0;
	const target = x.kind === 'syslog' ? `${x.host}:${x.port}` : x.url;
	await deliver(
		x,
		[{ id: 0, at, actor, action: 'settings.audit_export.test', target, detail: null, ip: null }],
		db
	);
	db.transaction(() => {
		// (by the setting alone, one that was saved and taken away meanwhile looked like nothing)
		if ((getSetting('audit_export_turn', db) ?? 0) !== before)
			throw new ExportChangedError('the target was changed meanwhile');
		putExport(x, db, at);
		ended(db);
	});
}
export function stopExport(db: Db = getDb()): void {
	db.transaction(() => {
		deleteSetting('audit_export', db);
		setSetting('audit_export_turn', (getSetting('audit_export_turn', db) ?? 0) + 1, db);
		deleteSetting('audit_export_state', db);
		ended(db);
	});
}
const ended = (db: Db): void =>
	void resolve('audit.export', 'target', { title: say('audit_export_ok') }, { db });

let running: Promise<void> | null = null;
/** Sends what is waiting; one at a time. */
export function sendAudit(db: Db = getDb(), now = Date.now()): Promise<void> {
	running ??= run(db, now).finally(() => (running = null));
	return running;
}
async function run(db: Db, now: number): Promise<void> {
	for (;;) {
		const x = getSetting('audit_export', db);
		const state = getSetting('audit_export_state', db);
		if (!x || !state) return;
		tellLost(state, db);
		const lines = db
			.select()
			.from(auditLog)
			.where(gt(auditLog.id, state.sent))
			.orderBy(asc(auditLog.id))
			.limit(BATCH)
			.all();
		if (!lines.length) return;
		let error: string | null = null;
		await deliver(x, lines, db).catch((err: unknown) => (error = errMessage(err)));
		// another target was set, or none, while these were on their way
		const current = getSetting('audit_export_state', db);
		if (current?.sent !== state.sent) return;
		if (JSON.stringify(getSetting('audit_export', db)) !== JSON.stringify(x)) return;
		if (error !== null) return waits(error, current, db, now);
		const at = new Date(now).toISOString();
		const sent = lines.at(-1)!.id;
		// a line that went from the log while it was on its way was counted as lost, and did arrive
		const there = db
			.select({ n: count() })
			.from(auditLog)
			.where(and(gt(auditLog.id, state.sent), lte(auditLog.id, sent)))
			.get();
		const lost = Math.max(0, (current.lost ?? 0) - (lines.length - (there?.n ?? 0)));
		setSetting(
			'audit_export_state',
			{ ...current, sent, at, error: null, since: null, ...(lost || current.lost ? { lost } : {}) },
			db
		);
		if (current.since) ended(db);
		if (lines.length < BATCH) return;
	}
}
/** Lines the full log let go before they were sent: told once for each time it happens. */
function tellLost(state: SettingValue<'audit_export_state'>, db: Db): void {
	const { lost = 0, lostTold = 0 } = state;
	if (lost <= lostTold) return;
	// both or neither: a notice that could not be written is not one that was given
	db.transaction(() => {
		setSetting('audit_export_state', { ...state, lostTold: lost }, db);
		notify(
			'audit.export',
			{
				severity: 'critical',
				title: say('audit_export_lost'),
				body: say('audit_export_lost_body', { count: lost - lostTold })
			},
			{ db }
		);
	});
}
function waits(
	error: string,
	state: SettingValue<'audit_export_state'>,
	db: Db,
	now: number
): void {
	const since = state.since ?? new Date(now).toISOString();
	if (!state.since) log.warn({ err: error }, 'the audit log did not reach the log server');
	setSetting('audit_export_state', { ...state, error: error.slice(0, 500), since }, db);
	if (now - Date.parse(since) < TELL_AFTER_MS) return;
	fire(
		'audit.export',
		'target',
		{
			severity: 'critical',
			title: say('audit_export_late'),
			body: say('audit_export_late_body', { error })
		},
		{ db }
	);
}

let soon: ReturnType<typeof setTimeout> | null = null;
/** Every new line sets the sending off, a moment later; the schedule goes on after a failure. */
export function watchAudit(): void {
	onAudit(() => {
		if (soon) return;
		soon = setTimeout(() => {
			soon = null;
			if (!getSetting('audit_export') || getSetting('audit_export_state')?.since) return;
			sendAudit().catch((err: unknown) => log.error({ err }, 'audit log not sent'));
		}, SOON_MS);
		soon.unref();
	});
}

export function exportView(db: Db = getDb()): AuditExportView | null {
	const x = getSetting('audit_export', db);
	const state = getSetting('audit_export_state', db);
	if (!x || !state) return null;
	const { kind, url, host, port, tls, allowPrivate, tokenEnc, ca } = x;
	const left = db.select({ n: count() }).from(auditLog).where(gt(auditLog.id, state.sent)).get();
	return {
		...{ kind, url, host, port, tls, allowPrivate },
		ca: ca ?? '',
		hasToken: tokenEnc !== null,
		at: state.at,
		error: state.error,
		waiting: left?.n ?? 0,
		lost: state.lost ?? 0
	};
}
