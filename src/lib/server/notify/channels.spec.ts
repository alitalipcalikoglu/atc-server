import { escapeHtml } from '#lib/server/platform/html.js';
import { describe, expect, it } from 'vitest';
import {
	checkTarget,
	isPublicAddress,
	pinnedLookup,
	UnsafeTargetError
} from '#lib/server/platform/safe-fetch.js';
import { mailHtml, plainText, subject, telegramHtml, truncate } from './render.js';
import { sign, webhookBody } from './channels/webhook.js';
import { pushPayload, pushRefusal, pushTopic, vapidSubject } from './channels/webpush.js';
import { channelConfigs } from './channels/types.js';
import { digest } from './digest.js';
import type { Message } from '#lib/shared/notify.js';

const ctx = {
	appName: 'ATC Server',
	panelUrl: 'https://panel.example.com',
	hostname: 'srv1',
	language: 'en' as const
};
const msg: Message = {
	kind: 'disk.high',
	key: '/',
	severity: 'critical',
	state: 'firing',
	title: 'Disk / is 97% full <b>',
	body: '1.2 GiB free & shrinking',
	data: { percent: 97 },
	at: '2026-12-14T10:00:00.000Z'
};

describe('safe fetch', () => {
	it('classifies addresses', () => {
		for (const a of [
			'127.0.0.1',
			'10.1.2.3',
			'172.16.5.5',
			'192.168.1.1',
			'169.254.169.254',
			'100.64.0.1',
			'0.0.0.0',
			'224.0.0.1',
			'::1',
			'fe80::1',
			'fd00::1',
			'::ffff:10.0.0.1',
			'::ffff:a00:1',
			'64:ff9b::a00:1',
			'2001:db8::1'
		])
			expect(isPublicAddress(a), a).toBe(false);
		for (const a of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700::1111', '::ffff:8.8.8.8'])
			expect(isPublicAddress(a), a).toBe(true);
	});
	it('refuses unsafe targets before connecting', async () => {
		await expect(checkTarget('http://example.com/')).rejects.toThrow(UnsafeTargetError);
		await expect(checkTarget('https://user:pw@example.com/')).rejects.toThrow(/credentials/);
		await expect(checkTarget('https://127.0.0.1/')).rejects.toThrow(/non-public/);
		await expect(checkTarget('https://[::1]/')).rejects.toThrow(/non-public/);
		await expect(checkTarget('https://localhost/')).rejects.toThrow(UnsafeTargetError);
		await expect(
			checkTarget('https://10.0.0.5:8080/hook', { allowPrivate: true })
		).resolves.toMatchObject({ addresses: ['10.0.0.5'] });
		await expect(
			checkTarget('http://192.168.1.10/', { allowHttp: true, allowPrivate: true })
		).resolves.toBeTruthy();
		// plain http inside the own network never becomes plain http on the internet
		const own = { allowHttp: 'private', allowPrivate: true } as const;
		await expect(checkTarget('http://192.168.1.10/', own)).resolves.toBeTruthy();
		await expect(checkTarget('https://1.1.1.1/', own)).resolves.toBeTruthy();
		await expect(checkTarget('http://1.1.1.1/', own)).rejects.toThrow(/https required/);
		await expect(
			checkTarget('https://evil.example/', { hostSuffixes: ['.push.apple.com'] })
		).rejects.toThrow(/push service/);
	});
});

describe('rendering', () => {
	it('escapes and formats', () => {
		expect(escapeHtml('<a & b>')).toBe('&lt;a &amp; b&gt;');
		// inside href="…": a quote ended the attribute
		expect(escapeHtml(`"x' y`)).toBe('&quot;x&#39; y');
		expect(subject(msg, ctx)).toBe('🔴 [srv1] Disk / is 97% full <b>');
		expect(plainText(msg, ctx)).toContain('1.2 GiB free & shrinking');
		expect(plainText(msg, ctx)).toContain('https://panel.example.com');
		const tg = telegramHtml(msg, ctx);
		expect(tg).toContain('<b>Disk / is 97% full &lt;b&gt;</b>');
		expect(tg).not.toContain('<b>Disk / is 97% full <b>');
		// regression: one that was sent hours later did not say when it had happened
		expect(tg).toContain(`${msg.at.slice(0, 10)} ${msg.at.slice(11, 19)} UTC`);
		expect(mailHtml({ ...msg, state: 'resolved' }, ctx)).toContain('#1a7f37');
		expect(mailHtml(msg, ctx)).toContain('&amp; shrinking');
		expect(truncate('a'.repeat(10), 5)).toBe('aaaa…');
		const d = digest([msg, { ...msg, key: '/data', severity: 'warning', title: 'second' }]);
		expect(plainText(d, ctx)).toContain('• second');
		expect(telegramHtml(d, ctx)).toContain('• second');
	});
	// regression: a long digest was cut inside a tag, and Telegram refused all of it
	it('leaves whole lines out of a long Telegram message', () => {
		const closed = (html: string) => {
			expect(html.length).toBeLessThan(4096);
			for (const tag of ['b', 'i', 'a'])
				expect(html.match(new RegExp(`<${tag}[ >]`, 'g'))?.length ?? 0).toBe(
					html.match(new RegExp(`</${tag}>`, 'g'))?.length ?? 0
				);
			// no entity is cut either
			expect(html.replace(/&(amp|lt|gt|quot|#39);/g, '')).not.toContain('&');
			expect(html).toContain('https://panel.example.com');
		};
		const many = Array.from({ length: 60 }, (_, i) => ({
			...msg,
			key: `k${i}`,
			title: `Disk <${i}>`,
			body: '&'.repeat(5 + i)
		}));
		const html = telegramHtml(digest(many), ctx);
		closed(html);
		expect(html).toMatch(/\n… \+\d+\n/);
		closed(telegramHtml({ ...msg, body: '<&>'.repeat(3000) }, ctx));
		closed(telegramHtml({ ...msg, title: '&'.repeat(5000) }, ctx));
	});
	it('signs webhooks like GitHub and validates configs', () => {
		const body = webhookBody(msg, ctx);
		expect(body).toMatchObject({
			event: 'alert.firing',
			kind: 'disk.high',
			host: 'srv1',
			url: 'https://panel.example.com'
		});
		const s = sign('secret', '1700000000', JSON.stringify(body));
		expect(s).toMatch(/^sha256=[0-9a-f]{64}$/);
		expect(sign('other', '1700000000', JSON.stringify(body))).not.toBe(s);
		expect(
			channelConfigs.telegram.safeParse({
				botToken: '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789abc',
				chatId: '-100123'
			}).success
		).toBe(true);
		expect(channelConfigs.telegram.safeParse({ botToken: 'nope', chatId: 'x' }).success).toBe(
			false
		);
		expect(channelConfigs.ntfy.parse({ topic: 'atc-alerts-x1' })).toMatchObject({
			baseUrl: 'https://ntfy.sh',
			token: ''
		});
		expect(
			channelConfigs.smtp.safeParse({
				host: 'smtp.example.com',
				from: 'panel@example.com',
				to: 'me@example.com'
			}).success
		).toBe(true);
	});
});

describe('pinnedLookup', () => {
	it('answers undici (all: true) with the array form and legacy callers with address + family', () => {
		const lookup = pinnedLookup(['159.203.148.75', '2606:4700::1']);
		const seen: unknown[][] = [];
		lookup('ntfy.sh', { all: true }, (...a) => seen.push(a));
		lookup('ntfy.sh', undefined, (...a) => seen.push(a));
		expect(seen[0]).toEqual([null, [{ address: '159.203.148.75', family: 4 }]]);
		expect(seen[1]).toEqual([null, '2606:4700::1', 6]);
	});
});

describe('browser push payload', () => {
	it('carries the open alert count for the app icon badge', () => {
		const msg = {
			kind: 'disk.high',
			key: '/',
			severity: 'warning',
			state: 'firing',
			title: 'Disk / at 91%',
			body: '',
			at: '2026-12-18T10:00:00.000Z'
		} as unknown as Message;
		const ctx = {
			appName: 'ATC',
			panelUrl: 'https://panel.example',
			hostname: 'h',
			language: 'en' as const
		};
		const p = JSON.parse(pushPayload(msg, ctx, 3)) as { badge: number; url: string };
		expect(p.badge).toBe(3);
		expect(p.url).toBe('https://panel.example/notifications');
		expect((JSON.parse(pushPayload(msg, ctx)) as { badge: number }).badge).toBe(0);
	});

	it('signs with a bare https origin and says why a push service refused', () => {
		expect(vapidSubject('https://panel.example:8443/x/')).toBe('https://panel.example:8443');
		expect(vapidSubject('http://10.0.0.5:3900')).toBe('mailto:admin@localhost');
		expect(vapidSubject(null)).toBe('mailto:admin@localhost');
		expect(pushRefusal(400, '{"reason":"BadJwtToken"}')).toBe('HTTP 400 (BadJwtToken)');
		expect(pushRefusal(403, 'the key in the authorization header does\nnot match')).toBe(
			'HTTP 403 (the key in the authorization header does not match)'
		);
		expect(pushRefusal(400, '')).toBe('HTTP 400');
	});

	it('gives every event a topic Apple accepts: 24 base64url characters that decode', () => {
		for (const [kind, key] of [
			['test', 'test'],
			['disk.full', '/var/lib/docker'],
			['backup.failed', 'x'.repeat(300)]
		]) {
			const t = pushTopic(kind, key);
			expect(t).toMatch(/^[A-Za-z0-9_-]{24}$/);
			expect(Buffer.from(t, 'base64url').toString('base64url')).toBe(t);
			expect(pushTopic(kind, key)).toBe(t);
		}
		expect(pushTopic('test', 'a')).not.toBe(pushTopic('test', 'b'));
	});
});
