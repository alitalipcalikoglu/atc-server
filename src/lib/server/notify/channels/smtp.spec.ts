import { createServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import type { Message } from '#lib/shared/notify.js';
import { channelConfigs } from './types.js';
import { smtp, verifySmtp } from './smtp.js';

const message = {
	kind: 'test',
	key: '',
	severity: 'info',
	state: 'oneshot',
	title: 'Test',
	body: '',
	data: {},
	at: '2026-12-20T10:00:00.000Z'
} as Message;
const ctx = { appName: 'ATC', panelUrl: null, hostname: 'h', language: 'en' as const };
const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

/** A mail server that speaks with `talk`; counts its open connections. */
async function mailServer(talk: (s: Socket) => void) {
	const open = new Set<Socket>();
	const server = createServer((s) => {
		open.add(s);
		s.on('error', () => undefined);
		s.on('close', () => open.delete(s));
		talk(s);
	});
	servers.push(server);
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const config = channelConfigs.smtp.parse({
		host: '127.0.0.1',
		port: (server.address() as AddressInfo).port,
		from: 'panel@example.com',
		to: 'me@example.com',
		allowPlaintext: true,
		allowPrivate: true
	});
	return { config, open };
}

// after 90 seconds the panel gave a send up, but its connection stayed open and the retry opened
// another one beside it
it('closes the connection to a mail server that only trickles', async () => {
	const { config, open } = await mailServer((s) => {
		const drip = setInterval(() => s.write('220-wait\r\n'), 20);
		s.on('close', () => clearInterval(drip));
	});
	const stop = new AbortController();
	const sent = smtp.send(config, message, { ...ctx, signal: stop.signal });
	await vi.waitFor(() => expect(open.size).toBe(1));
	stop.abort();
	await expect(sent).resolves.toMatchObject({ ok: false, permanent: false });
	await vi.waitFor(() => expect(open.size).toBe(0));
});

it('delivers a message over the connection it opened itself', async () => {
	let data = '';
	const { config, open } = await mailServer((s) => {
		s.write('220 hi\r\n');
		let body = false;
		s.on('data', (d) => {
			const text = d.toString();
			if (body) {
				data += text;
				if (data.endsWith('\r\n.\r\n')) {
					body = false;
					s.write('250 queued\r\n');
				}
				return;
			}
			if (/^DATA/i.test(text)) {
				body = true;
				s.write('354 go\r\n');
			} else if (/^QUIT/i.test(text)) s.end('221 bye\r\n');
			else s.write('250 ok\r\n');
		});
	});
	await verifySmtp(config);
	await expect(smtp.send(config, message, ctx)).resolves.toMatchObject({ ok: true });
	expect(data).toContain('To: me@example.com');
	await vi.waitFor(() => expect(open.size).toBe(0));
});
