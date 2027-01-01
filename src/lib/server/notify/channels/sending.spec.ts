// What really leaves the panel: every channel against a server here that answers as its service does.
// The browser tests send nothing, so without these a token in an error text, a browser that is never
// forgotten or a signature nobody can check broke no test.
import { createECDH, createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '#lib/shared/notify.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { pushSubscription, user } from '#lib/server/db/schema.js';

const local = vi.hoisted(() => ({ base: '', asked: [] as { url: string; policy: unknown }[] }));
vi.mock('#lib/server/platform/safe-fetch.js', async (original) => {
	const real = await original<typeof import('#lib/server/platform/safe-fetch.js')>();
	return {
		...real,
		safeFetch: (url: string, init: never, policy: unknown) => {
			local.asked.push({ url, policy });
			return real.safeFetch(local.base, init, { allowHttp: true, allowPrivate: true });
		}
	};
});
const db = testDb();
vi.mock('#lib/server/db/index.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	getDb: () => db
}));
const { telegram } = await import('./telegram.js');
const { ntfy } = await import('./ntfy.js');
const { webhook, sign } = await import('./webhook.js');
const { webpushChannel } = await import('./webpush.js');
const { channelConfigs } = await import('./types.js');

type Got = { headers: IncomingHttpHeaders; body: string };
const got: Got[] = [];
let answer = { status: 200, body: '' };
const server = createServer((req, res) => {
	const parts: Buffer[] = [];
	req.on('data', (c: Buffer) => parts.push(c));
	req.on('end', () => {
		got.push({ headers: req.headers, body: Buffer.concat(parts).toString('utf8') });
		res.writeHead(answer.status).end(answer.body);
	});
});
beforeAll(async () => {
	await new Promise<void>((up) => server.listen(0, '127.0.0.1', up));
	local.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));
beforeEach(() => {
	got.length = local.asked.length = 0;
	answer = { status: 200, body: '' };
});

const msg: Message = {
	kind: 'disk.high',
	key: '/',
	severity: 'critical',
	state: 'firing',
	title: 'Disk is full',
	body: '95%',
	data: {},
	at: '2027-01-01T00:00:00.000Z'
};
const ctx = {
	appName: 'Panel',
	panelUrl: 'https://panel.example.test',
	hostname: 'srv1',
	language: 'en' as const
};

describe('telegram', () => {
	const token = `123456789:${'A'.repeat(35)}`;
	const config = channelConfigs.telegram.parse({ botToken: token, chatId: '-1001' });
	const replies = (status: number, more: object = {}) =>
		(answer = {
			status,
			body: JSON.stringify({ ok: status === 200, error_code: status, ...more })
		});

	it('sends to the chat of the bot, and only to Telegram', async () => {
		replies(200);
		expect(await telegram.send(config, msg, ctx)).toEqual({ ok: true });
		expect(local.asked).toEqual([
			{
				url: `https://api.telegram.org/bot${token}/sendMessage`,
				policy: { hostSuffixes: ['api.telegram.org'] }
			}
		]);
		expect(JSON.parse(got[0].body)).toMatchObject({
			chat_id: -1001,
			parse_mode: 'HTML',
			disable_notification: false
		});
	});

	it('gives up on what another try does not mend, and on nothing else', async () => {
		for (const [status, permanent] of [
			[400, true],
			[401, true],
			[403, true],
			[404, true],
			[429, false],
			[500, false]
		] as const) {
			replies(status);
			expect(await telegram.send(config, msg, ctx), String(status)).toMatchObject({
				ok: false,
				permanent
			});
		}
	});

	it('never writes the token of the bot into an error', async () => {
		replies(404, { description: `no bot ${token} at /bot${token}/sendMessage` });
		const r = await telegram.send(config, msg, ctx);
		expect(JSON.stringify(r)).toContain('***');
		expect(JSON.stringify(r)).not.toContain(token);
	});
});

describe('ntfy', () => {
	const config = channelConfigs.ntfy.parse({
		baseUrl: 'https://ntfy.example.test',
		topic: 'my-topic',
		token: 'tk_secret'
	});
	it('signs in with the token and names the topic', async () => {
		expect(await ntfy.send(config, msg, ctx)).toMatchObject({ ok: true });
		expect(local.asked[0]).toEqual({
			url: 'https://ntfy.example.test/',
			policy: { allowHttp: false, allowPrivate: false }
		});
		expect(got[0].headers.authorization).toBe('Bearer tk_secret');
		expect(JSON.parse(got[0].body)).toMatchObject({
			topic: 'my-topic',
			title: '[srv1] Disk is full',
			priority: 5,
			click: 'https://panel.example.test'
		});
	});
	it('sends no sign-in without a token, and tries a busy server again', async () => {
		answer.status = 429;
		const open = { ...config, token: '' };
		expect(await ntfy.send(open, msg, ctx)).toMatchObject({ ok: false, permanent: false });
		expect(got[0].headers.authorization).toBeUndefined();
		answer.status = 403;
		expect(await ntfy.send(open, msg, ctx)).toMatchObject({ ok: false, permanent: true });
	});
});

describe('webhook', () => {
	it('signs the time and the body as the documentation says', async () => {
		const config = channelConfigs.webhook.parse({ url: 'https://h.example.test/x', secret: 'key' });
		expect(await webhook.send(config, msg, ctx)).toMatchObject({ ok: true });
		const { headers, body } = got[0];
		const time = String(headers['x-atc-timestamp']);
		expect(Math.abs(Number(time) * 1000 - Date.now())).toBeLessThan(60_000);
		expect(headers['x-atc-signature-256']).toBe(
			`sha256=${createHmac('sha256', 'key').update(`${time}.${body}`).digest('hex')}`
		);
		// by `printf '1700000000.{}' | openssl dgst -sha256 -hmac secret`
		expect(sign('secret', '1700000000', '{}')).toBe(
			'sha256=b8569b78799ff9e3cbff0fc2d63a33a2b57f3282abd07c37ae5e8e7d79a5f163'
		);
	});
});

describe('browser notifications', () => {
	const browser = (id: string) => {
		const pair = createECDH('prime256v1');
		pair.generateKeys();
		return {
			id,
			userId: 1,
			endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
			p256dh: pair.getPublicKey().toString('base64url'),
			auth: randomBytes(16).toString('base64url'),
			userAgent: 'test',
			createdAt: '2027-01-01T00:00:00.000Z'
		};
	};
	const kept = () =>
		db
			.select()
			.from(pushSubscription)
			.all()
			.map((s) => s.id);
	beforeAll(() => {
		db.insert(user)
			.values({
				id: 1,
				username: 'owner',
				passwordHash: 'x',
				createdAt: msg.at,
				updatedAt: msg.at
			})
			.onConflictDoNothing()
			.run();
	});
	beforeEach(() => {
		db.delete(pushSubscription).run();
		db.insert(pushSubscription).values(browser('one')).run();
	});

	it('sends an urgent one as urgent, sealed and signed', async () => {
		answer.status = 201;
		expect(await webpushChannel.send({}, msg, ctx)).toMatchObject({ ok: true });
		expect(local.asked[0].url).toBe('https://fcm.googleapis.com/fcm/send/one');
		const { headers, body } = got[0];
		expect(headers).toMatchObject({
			urgency: 'high',
			ttl: '86400',
			'content-encoding': 'aes128gcm'
		});
		expect(headers.authorization).toMatch(/^vapid t=/);
		expect(body).not.toContain('Disk is full');
		await webpushChannel.send({}, { ...msg, severity: 'warning' }, ctx);
		expect(got[1].headers.urgency).toBe('normal');
	});

	it('forgets a browser that gave its subscription up, and only such a one', async () => {
		for (const status of [500, 429, 403]) {
			answer.status = status;
			expect(await webpushChannel.send({}, msg, ctx)).toMatchObject({
				ok: false,
				permanent: false
			});
			expect(kept()).toEqual(['one']);
		}
		for (const status of [404, 410]) {
			db.insert(pushSubscription).values(browser('one')).onConflictDoNothing().run();
			answer.status = status;
			expect(await webpushChannel.send({}, msg, ctx)).toMatchObject({ ok: false, permanent: true });
			expect(kept()).toEqual([]);
		}
	});
});
