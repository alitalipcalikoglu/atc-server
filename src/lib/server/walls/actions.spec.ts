// The form of the outgoing traffic: what it refuses, and what it hands on.
import type { RequestEvent } from '@sveltejs/kit';
import { beforeEach, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => [] as unknown[][]);
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
vi.mock('./egress.js', () => ({
	hasRecord: (_kind: string, id: string) => id === 'blog',
	saveEgress: (...args: unknown[]) => Promise.resolve(void kept.push(args))
}));
const { egressAction } = await import('./actions.js');

const send = (fields: Record<string, string>) =>
	egressAction('stack')({
		request: new Request('http://panel.test', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		locals: {},
		getClientAddress: () => '203.0.113.1'
	} as unknown as RequestEvent);

beforeEach(() => void (kept.length = 0));

it('takes a line for each destination, and each only once', async () => {
	const allow = 'api.example.test\r\n\n 10.0.0.0/8 , API.example.test';
	expect(await send({ id: 'blog', limited: 'on', allow })).toMatchObject({ ok: true });
	expect(kept).toEqual([
		[
			'stack',
			'blog',
			[
				{ host: 'api.example.test', port: null },
				{ host: '10.0.0.0/8', port: null }
			]
		]
	]);
});

it('names the line it does not understand and keeps nothing', async () => {
	const r = await send({ id: 'blog', limited: 'on', allow: 'api.example.test\nhttps://x.test/a' });
	expect(r).toMatchObject({
		ok: false,
		fieldErrors: { allow: expect.stringContaining('https://x.test/a') as string }
	});
	expect(await send({ id: 'gone', limited: 'on' })).toMatchObject({ ok: false });
	expect(await send({ id: 'blog', limited: 'on', allow: 'a.test\n'.repeat(201) })).toMatchObject({
		ok: false
	});
	expect(kept).toEqual([]);
});

it('opens everything again when the switch is off, whatever the lines say', async () => {
	expect(await send({ id: 'blog', allow: 'not a line !' })).toMatchObject({ ok: true });
	expect(kept).toEqual([['stack', 'blog', null]]);
});
