// The audit log sent elsewhere, against log servers that listen here.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTls } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '#lib/server/crypto.js';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import * as schema from '#lib/server/db/schema.js';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { auditLog, notificationEvent } from '#lib/server/db/schema.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { pruneRecords } from '#lib/server/panel/records.js';
import { audit, auditRetry, trimAudit, unwrittenAudit, writeLeftAudit } from './audit.js';
import { leftWaiting } from './audit-waiting.js';
import {
	ExportChangedError,
	exportView,
	sendAudit,
	startExport,
	stopExport,
	TELL_AFTER_MS,
	type AuditExport
} from './audit-export.js';

const own = vi.hoisted(() => ({ dir: '' }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { config } = await importActual<typeof import('#lib/server/config.js')>();
	return {
		config: {
			...config,
			get DATA_DIR() {
				return own.dir || config.DATA_DIR;
			}
		}
	};
});

let db: Db;
/** The same database under another handle, as the next run of the panel has it. */
const drizzleOver = (of: Db): Db => drizzle(of.$client, { schema });
let servers: Server[] = [];
beforeEach(() => (db = testDb()));
afterEach(() => {
	for (const s of servers) s.close();
	servers = [];
});
const listen = async (s: Server, port = 0): Promise<number> => {
	servers.push(s);
	await new Promise<void>((r) => s.listen(port, '127.0.0.1', r));
	return (s.address() as AddressInfo).port;
};
/** What a log server reads: the counted messages of every connection. */
function reader() {
	const got: string[] = [];
	const take = (socket: Socket) => {
		const parts: Buffer[] = [];
		socket.on('data', (d: Buffer) => parts.push(d));
		socket.on('error', () => {});
		socket.on('end', () => {
			let all = Buffer.concat(parts);
			while (all.length) {
				const at = all.indexOf(32);
				const size = Number(all.subarray(0, at).toString());
				got.push(all.subarray(at + 1, at + 1 + size).toString());
				all = all.subarray(at + 1 + size);
			}
		});
	};
	const actions = () =>
		got.map((l) => (JSON.parse(l.slice(l.indexOf('\ufeff') + 1)) as { action: string }).action);
	return { got, take, actions };
}
const syslog = (port: number, more: Partial<AuditExport> = {}): AuditExport => ({
	...{ kind: 'syslog', url: '', host: '127.0.0.1', port, tls: false, allowPrivate: true },
	...{ tokenEnc: null, ca: null },
	...more
});
const write = (action: string, detail?: Record<string, unknown>) =>
	audit('admin', action, 'hedef', detail, '203.0.113.7', db);

describe('sending the audit log by syslog', () => {
	// regression: a line was told apart by its number and the name of the server; an older database
	// put back counts from an old number again, and two servers can have one name
	it('gives every line a mark of its own, also when the numbers start over', async () => {
		const { got, take } = reader();
		const port = await listen(createServer(take));
		type Sent = { id: number; uid: string; serverId: string };
		const sent = () => got.map((l) => JSON.parse(l.slice(l.indexOf('\ufeff') + 1)) as Sent);
		await startExport(syslog(port), 'admin', db);
		write('apps.create');
		await sendAudit(db);
		const older = db;
		db = testDb();
		setSetting('server_identity', getSetting('server_identity', older)!, db);
		await startExport(syslog(port), 'admin', db);
		write('apps.remove');
		await sendAudit(db);
		const lines = sent().filter((l) => l.id > 0);
		expect(lines.map((l) => l.id)).toEqual([1, 1]);
		expect(new Set(lines.map((l) => l.uid)).size).toBe(2);
		expect(new Set(lines.map((l) => l.serverId)).size).toBe(1);
		// the same line sent again has the same mark
		setSetting('audit_export_state', { ...getSetting('audit_export_state', db)!, sent: 0 }, db);
		await sendAudit(db);
		expect(sent().at(-1)!.uid).toBe(lines[1].uid);
		// another server of the same name
		db = testDb();
		await startExport(syslog(port), 'admin', db);
		expect(sent().at(-1)!.serverId).not.toBe(lines[0].serverId);
	});

	it('sends what is written from then on, once and in order', async () => {
		const { got, take, actions } = reader();
		const port = await listen(createServer(take));
		write('apps.create');
		await startExport(syslog(port), 'admin', db);
		expect(actions()).toEqual(['settings.audit_export.test']);
		write('apps.deploy', { ad: 'Çiçek' });
		write('auth.login.fail');
		await sendAudit(db);
		await sendAudit(db);
		expect(actions().slice(1)).toEqual(['apps.deploy', 'auth.login.fail']);
		expect(got[1]).toMatch(/^<110>1 \d{4}-\d\d-\d\dT[\d:.]+Z \S+ atc-server - audit - \ufeff\{/);
		expect(got[1]).toContain('Çiçek');
		// what failed has a severity of its own
		expect(got[2]).toMatch(/^<108>1 /);
		expect(exportView(db)).toMatchObject({ waiting: 0, error: null });
	});

	// regression: a new token threw the waiting lines away, and with them the count of the lost ones
	it('goes on where it was when the same place is saved again', async () => {
		const { take, actions } = reader();
		const port = await listen(createServer(take));
		await startExport(syslog(port), 'admin', db);
		write('apps.deploy');
		setSetting('audit_export_state', { ...getSetting('audit_export_state', db)!, lost: 7 }, db);
		await startExport(syslog(port, { tokenEnc: encryptSecret('new') }), 'admin', db);
		expect(getSetting('audit_export_state', db)).toMatchObject({ lost: 7 });
		await sendAudit(db);
		expect(actions()).toContain('apps.deploy');
	});

	// regression: a target tried for seconds was stored after somebody had switched the sending off
	it('does not come back when it was stopped while it was tried', async () => {
		const { take } = reader();
		const port = await listen(createServer(take));
		await startExport(syslog(port), 'admin', db);
		const tried = startExport(syslog(port, { tokenEnc: encryptSecret('x') }), 'admin', db);
		stopExport(db);
		await expect(tried).rejects.toThrow(ExportChangedError);
		expect(getSetting('audit_export', db)).toBeUndefined();
	});

	// regression: a finished change answered as a failed one, and a running job came back without its id
	it('does not let a line that cannot be written undo what it tells of', () => {
		db.$client.exec(
			"create trigger full before insert on audit_log begin select raise(abort, 'disk full'); end"
		);
		expect(() => write('apps.create')).not.toThrow();
		expect(db.select().from(auditLog).all()).toEqual([]);
		// regression: the line was in the journal of the panel only, and nobody was told
		write('apps.remove');
		expect(unwrittenAudit(db)).toBe(2);
		db.$client.exec('drop trigger full');
		write('apps.stop');
		expect(unwrittenAudit(db)).toBe(0);
		expect(
			db
				.select()
				.from(auditLog)
				.all()
				.map((l) => l.action)
		).toEqual(['apps.create', 'apps.remove', 'apps.stop']);
	});

	it('writes waiting lines by itself, and says how many it could not keep', async () => {
		auditRetry.ms = 5;
		db.$client.exec(
			"create trigger full before insert on audit_log begin select raise(abort, 'disk full'); end"
		);
		for (let i = 0; i < 1003; i++) write(`x.n${i}`);
		expect(unwrittenAudit(db)).toBe(1003);
		db.$client.exec('drop trigger full');
		await vi.waitFor(() => expect(unwrittenAudit(db)).toBe(0));
		const lines = db.select().from(auditLog).all();
		expect(lines).toHaveLength(1001);
		expect(lines[0]).toMatchObject({ action: 'system.audit_lost', detail: '{"lines":3}' });
		expect(lines[1].action).toBe('x.n3');
	});

	// regression: lines that waited were in memory only, and gone with the panel
	it('keeps waiting lines on the disk over a restart, and writes each once', () => {
		own.dir = mkdtempSync(join(tmpdir(), 'audit-'));
		writeLeftAudit(db);
		db.$client.exec(
			"create trigger full before insert on audit_log begin select raise(abort, 'disk full'); end"
		);
		write('apps.create', { a: 1 });
		write('apps.remove');
		// the panel ends here; the next one opens the same database anew
		const next = drizzleOver(db);
		db.$client.exec('drop trigger full');
		audit('admin', 'apps.create', 'hedef', { a: 1 }, '203.0.113.7', next);
		const waits = leftWaiting();
		expect(waits.map((l) => l.action)).toEqual(['apps.create', 'apps.remove']);
		next.update(auditLog).set({ at: waits[0].at }).run();
		writeLeftAudit(next);
		const actions = next.select().from(auditLog).all();
		expect(actions.map((l) => l.action)).toEqual(['apps.create', 'apps.remove']);
		expect(leftWaiting()).toEqual([]);
		rmSync(own.dir, { recursive: true, force: true });
		own.dir = '';
	});

	// regression: a target saved and taken away while another one was tried looked like nothing
	it('refuses a try that a save and a stop have overtaken', async () => {
		const port = await listen(createServer(reader().take));
		await startExport(syslog(port), 'admin', db);
		stopExport(db);
		// this one closes only when another target was saved and taken away meanwhile
		const slow = createServer({ allowHalfOpen: true }, (socket) => {
			socket.resume();
			socket.on('end', () => {
				void startExport(syslog(port), 'admin', db).then(() => {
					stopExport(db);
					socket.end();
				});
			});
		});
		const slowPort = await listen(slow);
		await expect(startExport(syslog(slowPort), 'admin', db)).rejects.toThrow(ExportChangedError);
		expect(getSetting('audit_export', db)).toBeUndefined();
	});

	// regression: the same settings saved twice were one and the same: the try of the first ended as
	// if nobody had saved since
	it('tells two saves of the same target apart', async () => {
		const { take } = reader();
		const port = await listen(createServer(take));
		await startExport(syslog(port), 'admin', db);
		const first = getSetting('audit_export', db)!.rev;
		await startExport(syslog(port), 'admin', db);
		expect(getSetting('audit_export', db)!.rev).not.toBe(first);
		expect(exportView(db)).not.toHaveProperty('rev');
	});

	it('sends more than one message holds', async () => {
		const { take, actions } = reader();
		await startExport(syslog(await listen(createServer(take))), 'admin', db);
		for (let i = 0; i < 450; i++) write(`x.n${i}`);
		await sendAudit(db);
		expect(actions().slice(1)).toEqual(Array.from({ length: 450 }, (_, i) => `x.n${i}`));
	});

	it('keeps the lines while the server is away, tells of it once and goes on after it', async () => {
		const first = reader();
		const server = createServer(first.take);
		const port = await listen(server);
		await startExport(syslog(port), 'admin', db);
		await new Promise((r) => server.close(r));
		write('apps.stop');
		const now = Date.now();
		await sendAudit(db, now);
		expect(exportView(db)).toMatchObject({
			waiting: 1,
			error: expect.stringMatching(/ECONNREFUSED/) as string
		});
		const events = () =>
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => [e.kind, e.state]);
		expect(events()).toEqual([]);
		await sendAudit(db, now + TELL_AFTER_MS);
		expect(events()).toEqual([['audit.export', 'firing']]);
		const again = reader();
		await listen(createServer(again.take), port);
		write('apps.start');
		await sendAudit(db, now + TELL_AFTER_MS + 60_000);
		expect(again.actions()).toEqual(['apps.stop', 'apps.start']);
		expect(events()).toEqual([['audit.export', 'resolved']]);
	});

	// regression: lines that waited for the log server went with the old ones, and nobody was told
	it('keeps waiting lines past their age, and counts and tells those the bound takes', async () => {
		const first = reader();
		const server = createServer(first.take);
		const port = await listen(server);
		write('apps.old');
		await startExport(syslog(port), 'admin', db);
		await new Promise((r) => server.close(r));
		for (let i = 0; i < 6; i++) write(`apps.n${i}`);
		db.update(auditLog).set({ at: '2020-01-01T00:00:00.000Z' }).run();
		expect(await pruneRecords('audit', db)).toBe(1);
		expect(exportView(db)).toMatchObject({ waiting: 6, lost: 0 });
		expect(await trimAudit(db, 4)).toBe(2);
		expect(exportView(db)).toMatchObject({ waiting: 4, lost: 2 });
		const told = () =>
			db
				.select()
				.from(notificationEvent)
				.all()
				.filter((e) => e.state === 'oneshot');
		await sendAudit(db);
		await sendAudit(db);
		expect(told()).toHaveLength(1);
		const again = reader();
		await listen(createServer(again.take), port);
		await sendAudit(db);
		expect(again.actions()).toEqual(['apps.n2', 'apps.n3', 'apps.n4', 'apps.n5']);
		expect(exportView(db)).toMatchObject({ waiting: 0, error: null, lost: 2 });
		expect(told()).toHaveLength(1);
	});

	// regression: two trims at once counted the same lines twice, and lines that were on their way when
	// they went from the log were counted although they arrived
	it('counts a lost line once, and none that arrived', async () => {
		const first = reader();
		const server = createServer(first.take);
		const port = await listen(server);
		await startExport(syslog(port), 'admin', db);
		await new Promise((r) => server.close(r));
		for (let i = 0; i < 10; i++) write(`apps.n${i}`);
		await Promise.all([trimAudit(db, 8), trimAudit(db, 6), trimAudit(db, 6)]);
		expect(exportView(db)).toMatchObject({ waiting: 6, lost: 4 });
		const again = reader();
		await listen(createServer(again.take), port);
		const sending = sendAudit(db);
		await trimAudit(db, 3);
		expect(exportView(db)).toMatchObject({ lost: 7 });
		await sending;
		expect(again.actions()).toHaveLength(6);
		expect(exportView(db)).toMatchObject({ waiting: 0, lost: 4 });
	});

	it('is not set when nobody listens, and unencrypted only inside a private network', async () => {
		const port = await listen(createServer());
		await new Promise((r) => servers.pop()!.close(r));
		await expect(startExport(syslog(port), 'admin', db)).rejects.toThrow(/ECONNREFUSED/);
		await expect(startExport(syslog(port, { allowPrivate: false }), 'admin', db)).rejects.toThrow(
			/non-public/
		);
		await expect(startExport(syslog(port, { host: '1.1.1.1' }), 'admin', db)).rejects.toThrow(
			/https required/
		);
		expect(getSetting('audit_export', db)).toBeUndefined();
	});

	it('trusts a server over TLS only by an authority it knows', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-audit-'));
		try {
			const [key, cert] = [join(dir, 'k'), join(dir, 'c')];
			execFileSync(
				'openssl',
				[
					...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=log'],
					...['-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert]
				],
				{ stdio: 'ignore' }
			);
			const { take, actions } = reader();
			const ca = readFileSync(cert, 'utf8');
			const port = await listen(createTls({ key: readFileSync(key), cert: ca }, take));
			await expect(startExport(syslog(port, { tls: true }), 'admin', db)).rejects.toThrow(/self/);
			await startExport(syslog(port, { tls: true, ca }), 'admin', db);
			expect(actions()).toEqual(['settings.audit_export.test']);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('sending the audit log by HTTPS', () => {
	it('posts a list with the token, and keeps the lines a server refuses', async () => {
		const got: { token?: string; lines: { action: string; id: number }[] }[] = [];
		let status = 204;
		const http = createHttp((req, res) => {
			let body = '';
			req.on('data', (d: Buffer) => (body += d.toString()));
			req.on('end', () => {
				if (status < 300)
					got.push({ token: req.headers.authorization, lines: JSON.parse(body) as [] });
				res.writeHead(status).end();
			});
		});
		const url = `http://127.0.0.1:${await listen(http)}/audit`;
		const x = syslog(0, { kind: 'https', url, tokenEnc: encryptSecret('t-1') });
		await startExport(x, 'admin', db);
		write('apps.create');
		status = 500;
		await sendAudit(db);
		expect(exportView(db)).toMatchObject({ waiting: 1, error: 'HTTP 500', hasToken: true });
		expect(JSON.stringify(exportView(db))).not.toContain('tokenEnc');
		status = 200;
		await sendAudit(db);
		expect(got.map((g) => [g.token, g.lines.map((l) => l.action)])).toEqual([
			['Bearer t-1', ['settings.audit_export.test']],
			['Bearer t-1', ['apps.create']]
		]);
		stopExport(db);
		write('apps.remove');
		await sendAudit(db);
		expect(got).toHaveLength(2);
	});
});
