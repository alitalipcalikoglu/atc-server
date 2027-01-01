import { createServer, type IncomingHttpHeaders } from 'node:http';
import { createServer as createTcpServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../db/index.js';
import { notificationChannel, notificationOutbox } from '../db/schema.js';
import { fire, notify, resolve } from './events.js';
import { processOutbox, type Sender } from './outbox.js';
import { webhook } from './channels/webhook.js';
import { smtp, tlsOptions } from './channels/smtp.js';
import { channelConfigs } from './channels/types.js';
import { testDb } from '#lib/server/db/db-testing.js';

const t0 = new Date('2026-12-14T10:00:00Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const ctx = { appName: 'ATC Server', panelUrl: null, hostname: 'srv1', language: 'en' as const };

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
		db = testDb();
	});

	it('a hanging channel neither blocks the others nor the pass; the cap holds and order is kept', async () => {
		for (const id of ['slow', 'a', 'b', 'c', 'd']) channel(db, id);
		for (let i = 0; i < 3; i++)
			notify('test', { severity: 'info', title: `m${i}` }, { db, now: () => at(0) });
		const order: Record<string, string[]> = {};
		let live = 0;
		let peak = 0;
		let hanging = 0;
		let hangingPeak = 0;
		const send: Sender = async (c, m, delivery) => {
			// never answers: only the outbox timeout ends it (and gives its slot back)
			if (c.id === 'slow') {
				hangingPeak = Math.max(hangingPeak, ++hanging);
				return new Promise((_, stopped) =>
					delivery!.signal!.addEventListener('abort', () => {
						hanging--;
						stopped(new Error('stopped'));
					})
				);
			}
			live++;
			peak = Math.max(peak, live);
			try {
				await new Promise((r) => setTimeout(r, 5));
				(order[c.id] ??= []).push(m.title);
				return { ok: true };
			} finally {
				live--;
			}
		};
		const started = Date.now();
		const r = await processOutbox(send, { db, now: () => at(1), parallel: 3, timeoutMs: 200 });
		const took = Date.now() - started;
		// 4 working channels × 3 messages; each of the slow channel's messages timed out
		expect(r).toEqual({ sent: 12, failed: 3, dead: 0 });
		expect(took).toBeLessThan(2_000);
		// three slots, one of them held by the hanging channel
		expect(peak).toBe(2);
		for (const id of ['a', 'b', 'c', 'd']) expect(order[id]).toEqual(['m0', 'm1', 'm2']);
		const slow = rows(db).filter((o) => o.channelId === 'slow');
		expect(slow.map((o) => [o.status, o.attempts])).toEqual(Array(3).fill(['pending', 1]));
		// a send given up was left running beside its successor: now it is told to stop, and the next
		// one starts only after it did
		expect([hanging, hangingPeak]).toEqual([0, 1]);
	});

	// regression: one lock for the whole outbox kept later passes out until the hanging send ended
	it('closes a stored message that does not read, and sends the ones behind it', async () => {
		// regression: one damaged row stopped its channel for good
		channel(db, 'a');
		for (const title of ['m0', 'm1'])
			notify('test', { severity: 'info', title }, { db, now: () => at(0) });
		const first = rows(db)[0];
		db.update(notificationOutbox)
			.set({ payload: '{"kind":' })
			.where(eq(notificationOutbox.id, first.id))
			.run();
		const sent: string[] = [];
		const send: Sender = (_, m) => {
			sent.push(m.title);
			return Promise.resolve({ ok: true });
		};
		await processOutbox(send, { db, now: () => at(1) });
		expect(sent).toEqual(['m1']);
		expect(rows(db).map((r) => r.status)).toEqual(['dead', 'sent']);
	});

	it('serves the other channels in later passes while one still hangs, and never sends twice at once', async () => {
		channel(db, 'slow');
		channel(db, 'ok');
		notify('test', { severity: 'info', title: 'first' }, { db, now: () => at(0) });
		let release = () => {};
		const sent: string[] = [];
		const send: Sender = async (c, m) => {
			sent.push(`${c.id}:${m.title}`);
			if (c.id === 'slow' && m.title === 'first') await new Promise<void>((r) => (release = r));
			return { ok: true };
		};
		const first = processOutbox(send, { db, now: () => at(1) });
		await vi.waitFor(() => expect(sent).toHaveLength(2));
		await vi.waitFor(() => expect(rows(db).find((o) => o.channelId === 'ok')?.status).toBe('sent'));
		notify('test', { severity: 'info', title: 'second' }, { db, now: () => at(1) });
		expect(await processOutbox(send, { db, now: () => at(2) })).toMatchObject({ sent: 1 });
		expect(sent).toEqual(['slow:first', 'ok:first', 'ok:second']);
		release();
		expect(await first).toMatchObject({ sent: 2 });
		expect(await processOutbox(send, { db, now: () => at(3) })).toMatchObject({ sent: 1 });
		expect(sent.at(-1)).toBe('slow:second');
	});

	// regression: the retried rows were folded with newer ones, under another id
	it('retries a delivery with the same rows and id when newer messages wait beside it', async () => {
		channel(db, 'a');
		for (let i = 0; i < 5; i++)
			notify('test', { severity: 'info', title: `old${i}` }, { db, now: () => at(0) });
		const seen: { id?: string; titles: string[] }[] = [];
		let ok = false;
		const send: Sender = (_c, m, d) => {
			// stored before the send: a crash right after it keeps the id
			expect(rows(db).filter((o) => o.deliveryId === d?.id)).not.toHaveLength(0);
			seen.push({ id: d?.id, titles: (m.digest ?? [m]).map((x) => x.title) });
			return Promise.resolve(ok ? { ok: true } : { ok: false, error: 'boom' });
		};
		await processOutbox(send, { db, now: () => at(1) });
		for (let i = 0; i < 4; i++)
			notify('test', { severity: 'info', title: `new${i}` }, { db, now: () => at(1) });
		ok = true;
		expect(await processOutbox(send, { db, now: () => at(3) })).toMatchObject({ sent: 9 });
		expect(seen).toHaveLength(3);
		expect(seen[1]).toEqual(seen[0]);
		expect(seen[2].titles).toEqual(['new0', 'new1', 'new2', 'new3']);
		expect(seen[2].id).not.toBe(seen[0].id);
	});

	it('does not send a delivery whose rows were cleared while it waited for its turn', async () => {
		channel(db, 'a');
		for (const title of ['one', 'two'])
			notify('test', { severity: 'info', title }, { db, now: () => at(0) });
		const sent: string[] = [];
		const send: Sender = (_c, m) => {
			sent.push(m.title);
			db.delete(notificationOutbox).where(eq(notificationOutbox.status, 'pending')).run();
			return Promise.resolve({ ok: true });
		};
		await processOutbox(send, { db, now: () => at(1) });
		expect(sent).toEqual(['one']);
	});

	// regression: the channel was back with "it is up again", and "it is down" followed hours later
	describe('a channel that was down meanwhile', () => {
		const down = (min: number, severity: 'critical' | 'warning' = 'critical') =>
			fire('site.down', 'a', { severity, title: 'down' }, { db, now: () => at(min) });
		const up = (min: number) =>
			resolve('site.down', 'a', { title: 'up' }, { db, now: () => at(min) });
		const pass = async (min: number, ok: boolean) => {
			const sent: string[] = [];
			await processOutbox(
				(_c, m) => {
					if (!ok) return Promise.resolve({ ok: false, error: 'off' });
					sent.push(...(m.digest ?? [m]).map((d) => `${d.state}:${d.title}`));
					return Promise.resolve({ ok: true });
				},
				{ db, now: () => at(min) }
			);
			return sent;
		};
		beforeEach(() => channel(db, 'c'));

		it('does not hear of a beginning after the end', async () => {
			down(0);
			for (const min of [0, 1, 6, 21, 81]) expect(await pass(min, false)).toEqual([]);
			up(91);
			expect(await pass(91, true)).toEqual(['resolved:up']);
			for (let min = 92; min < 500; min += 7) expect(await pass(min, true)).toEqual([]);
			expect(rows(db).filter((r) => r.status === 'pending')).toEqual([]);
		});

		it('hears both in their order while both wait', async () => {
			down(0);
			await pass(0, false);
			up(1);
			expect(await pass(1, true)).toEqual(['firing:down', 'resolved:up']);
		});

		it('gets what else waited with the first message that goes through', async () => {
			down(0);
			for (const min of [0, 1, 6, 21, 81]) await pass(min, false);
			notify('test', { severity: 'info', title: 'hello' }, { db, now: () => at(90) });
			expect(await pass(90, true)).toEqual(['oneshot:hello']);
			expect(await pass(91, true)).toEqual(['firing:down']);
		});

		// regression: every message that went through pulled the refused ones forward, and where the
		// channel only slowed the sender down they used up their attempts within minutes
		it('does not hurry what waits at a channel that takes other messages all the time', async () => {
			notify('test', { severity: 'info', title: 'first' }, { db, now: () => at(0) });
			await pass(0, true);
			down(1);
			await pass(1, false);
			const waits = () => rows(db).find((r) => r.status === 'pending')!;
			const until = waits().nextAt;
			for (const [i, title] of ['a', 'b', 'c'].entries()) {
				const now = () => new Date(at(1).getTime() + (i + 1) * 10_000);
				notify('test', { severity: 'info', title }, { db, now });
				await processOutbox(() => Promise.resolve({ ok: true }), { db, now });
				expect(waits().nextAt).toBe(until);
			}
			expect(waits().attempts).toBe(1);
		});

		it('keeps the beginning with an end that waits for the quiet hours to be over', async () => {
			down(0, 'warning');
			await pass(0, false);
			up(1);
			const end = rows(db).at(-1)!;
			const morning = at(600).toISOString();
			db.update(notificationOutbox)
				.set({ nextAt: morning })
				.where(eq(notificationOutbox.id, end.id))
				.run();
			expect(await pass(2, true)).toEqual([]);
			expect(await pass(600, true)).toEqual(['firing:down', 'resolved:up']);
		});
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
			const cfg = channelConfigs.webhook.parse({ url, allowPrivate: true });
			const send: Sender = (_c, m, d) => webhook.send(cfg, m, { ...ctx, deliveryId: d?.id });
			expect(await processOutbox(send, { db, now: () => at(1) })).toMatchObject({ failed: 1 });
			status = 200;
			expect(await processOutbox(send, { db, now: () => at(3) })).toMatchObject({ sent: 1 });
			expect(seen).toHaveLength(2);
			expect(seen[0]['x-atc-delivery']).toBeTruthy();
			expect(seen[1]['x-atc-delivery']).toBe(seen[0]['x-atc-delivery']);
			expect(seen[0]['x-atc-delivery']).toBe(rows(db)[0].deliveryId);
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
