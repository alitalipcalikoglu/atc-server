import { createServer, type IncomingHttpHeaders } from 'node:http';
import { createServer as createTcpServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb, MIGRATIONS_FOLDER } from '../db/index.js';
import { notificationChannel, notificationOutbox } from '../db/schema.js';
import { notify } from './events.js';
import { deliveryId, processOutbox, type Sender } from './outbox.js';
import { webhook } from './channels/webhook.js';
import { smtp, tlsOptions } from './channels/smtp.js';
import { channelConfigs } from './channels/types.js';

const t0 = new Date('2026-12-14T10:00:00Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const ctx = { appName: 'ATC Server', panelUrl: null, hostname: 'srv1' };

type TestDb = ReturnType<typeof createDb>;
function channel(db: TestDb, id: string) {
	db.insert(notificationChannel)
		.values({
			id,
			kind: 'webhook',
			name: id,
			configEnc: 'x',
			createdAt: t0.toISOString(),
			updatedAt: t0.toISOString()
		})
		.run();
}
const rows = (db: TestDb) => db.select().from(notificationOutbox).all();

describe('outbox delivery', () => {
	let db: TestDb;
	beforeEach(() => {
		db = createDb(':memory:');
		migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
	});

	it('a hanging channel neither blocks the others nor the pass; the cap holds and order is kept', async () => {
		for (const id of ['slow', 'a', 'b', 'c', 'd']) channel(db, id);
		for (let i = 0; i < 3; i++)
			notify('test', { severity: 'info', title: `m${i}` }, { db, now: () => at(0) });
		const order: Record<string, string[]> = {};
		let live = 0;
		let peak = 0;
		const send: Sender = async (c, m) => {
			live++;
			peak = Math.max(peak, live);
			try {
				// never answers: only the outbox timeout ends it
				if (c.id === 'slow') await new Promise(() => undefined);
				await new Promise((r) => setTimeout(r, 5));
				(order[c.id] ??= []).push(m.title);
				return { ok: true };
			} finally {
				live--;
			}
		};
		const started = Date.now();
		const r = await processOutbox(send, { db, now: () => at(1), parallel: 2, timeoutMs: 200 });
		const took = Date.now() - started;
		// 4 working channels × 3 messages; the slow channel's first message timed out and its other
		// two wait for the next pass
		expect(r).toEqual({ sent: 12, failed: 1, dead: 0 });
		expect(took).toBeLessThan(2_000);
		expect(peak).toBeLessThanOrEqual(2);
		for (const id of ['a', 'b', 'c', 'd']) expect(order[id]).toEqual(['m0', 'm1', 'm2']);
		const slow = rows(db).filter((o) => o.channelId === 'slow');
		expect(slow.map((o) => o.status)).toEqual(['pending', 'pending', 'pending']);
		expect(slow[0]).toMatchObject({ attempts: 1, lastError: 'no answer within 0 s' });
		expect(slow.slice(1).map((o) => o.attempts)).toEqual([0, 0]);
	});

	it('gives every attempt of a delivery the same id, and a different delivery another one', () => {
		const a = { id: 1, channelId: 'x', createdAt: t0.toISOString() };
		const b = { id: 2, channelId: 'x', createdAt: t0.toISOString() };
		expect(deliveryId([a])).toBe(deliveryId([a]));
		expect(deliveryId([a, b])).toBe(deliveryId([b, a]));
		expect(deliveryId([a])).not.toBe(deliveryId([b]));
		expect(deliveryId([a])).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
	});

	describe('against a local receiver', () => {
		const seen: IncomingHttpHeaders[] = [];
		let status = 500;
		const server = createServer((req, res) => {
			seen.push(req.headers);
			req.resume();
			req.on('end', () => res.writeHead(status).end());
		});
		let url = '';
		beforeEach(async () => {
			seen.length = 0;
			status = 500;
			await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
			url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
		});
		afterEach(() => new Promise<void>((r) => server.close(() => r())));

		it('sends a retried webhook with the X-ATC-Delivery of its first attempt', async () => {
			channel(db, 'hook');
			notify('test', { severity: 'info', title: 'one' }, { db, now: () => at(0) });
			const cfg = channelConfigs.webhook.parse({ url, allowHttp: true, allowPrivate: true });
			const send: Sender = (_c, m, d) => webhook.send(cfg, m, { ...ctx, deliveryId: d?.id });
			expect(await processOutbox(send, { db, now: () => at(1) })).toMatchObject({ failed: 1 });
			status = 200;
			expect(await processOutbox(send, { db, now: () => at(3) })).toMatchObject({ sent: 1 });
			expect(seen).toHaveLength(2);
			expect(seen[0]['x-atc-delivery']).toBeTruthy();
			expect(seen[1]['x-atc-delivery']).toBe(seen[0]['x-atc-delivery']);
			expect(seen[0]['x-atc-delivery']).toBe(deliveryId(rows(db)));
		});
	});
});

/** A bare SMTP server that offers no STARTTLS and records the commands it got. */
function plainSmtp() {
	const commands: string[] = [];
	const sockets = new Set<Socket>();
	const server = createTcpServer((s) => {
		sockets.add(s);
		s.on('close', () => sockets.delete(s));
		let inData = false;
		let buf = '';
		s.write('220 fake ESMTP\r\n');
		s.on('data', (chunk) => {
			buf += chunk.toString('utf8');
			for (;;) {
				if (inData) {
					const end = buf.indexOf('\r\n.\r\n');
					if (end < 0) return;
					buf = buf.slice(end + 5);
					inData = false;
					s.write('250 queued\r\n');
					continue;
				}
				const nl = buf.indexOf('\r\n');
				if (nl < 0) return;
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 2);
				const verb = line.split(' ')[0].toUpperCase();
				commands.push(verb);
				if (verb === 'EHLO') s.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
				else if (verb === 'DATA') {
					inData = true;
					s.write('354 go\r\n');
				} else if (verb === 'QUIT') s.end('221 bye\r\n');
				else if (verb === 'AUTH') s.write('235 ok\r\n');
				else s.write('250 ok\r\n');
			}
		});
	});
	return {
		commands,
		listen: () =>
			new Promise<number>((r) =>
				server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port))
			),
		close: () =>
			new Promise<void>((r) => {
				for (const s of sockets) s.destroy();
				server.close(() => r());
			})
	};
}

describe('smtp encryption', () => {
	const base = {
		host: 'smtp.example.com',
		from: 'atc@example.com',
		to: 'ops@example.com'
	};
	it('requires STARTTLS on every port, port 25 included, and always verifies the certificate', () => {
		for (const port of [25, 587, 2525]) {
			const o = tlsOptions(channelConfigs.smtp.parse({ ...base, port }));
			expect(o, String(port)).toMatchObject({ secure: false, requireTLS: true });
			expect(o.tls.rejectUnauthorized).toBe(true);
		}
		expect(tlsOptions(channelConfigs.smtp.parse({ ...base, port: 465 })).secure).toBe(true);
		// the opt-out drops the requirement only for a channel without a login
		expect(
			tlsOptions(channelConfigs.smtp.parse({ ...base, port: 25, allowPlaintext: true })).requireTLS
		).toBe(false);
		expect(
			tlsOptions(channelConfigs.smtp.parse({ ...base, port: 25, allowPlaintext: true, user: 'u' }))
				.requireTLS
		).toBe(true);
	});

	const fake = plainSmtp();
	let port = 0;
	beforeEach(async () => {
		fake.commands.length = 0;
		port = await fake.listen();
	});
	afterEach(() => fake.close());
	const msg = {
		kind: 'test' as const,
		key: '',
		severity: 'info' as const,
		state: 'oneshot' as const,
		title: 't',
		body: 'b',
		data: {},
		at: t0.toISOString()
	};
	const cfg = (over: Record<string, unknown>) =>
		channelConfigs.smtp.parse({ ...base, host: '127.0.0.1', port, allowPrivate: true, ...over });

	it('sends nothing, and no login, to a server without STARTTLS', async () => {
		const r = await smtp.send(cfg({ user: 'u', password: 'secret-pw' }), msg, ctx);
		expect(r.ok).toBe(false);
		expect(fake.commands).not.toContain('AUTH');
		expect(fake.commands).not.toContain('MAIL');
		// the opt-out does not cover a login
		fake.commands.length = 0;
		const r2 = await smtp.send(
			cfg({ user: 'u', password: 'secret-pw', allowPlaintext: true }),
			msg,
			ctx
		);
		expect(r2.ok).toBe(false);
		expect(fake.commands).not.toContain('AUTH');
	});

	it('sends unencrypted only when allowed and without a login, with the delivery id', async () => {
		const r = await smtp.send(cfg({ allowPlaintext: true }), msg, { ...ctx, deliveryId: 'd-1' });
		expect(r).toMatchObject({ ok: true, detail: '<d-1@example.com>' });
		expect(fake.commands).toContain('DATA');
		expect(fake.commands).not.toContain('AUTH');
	});
});
