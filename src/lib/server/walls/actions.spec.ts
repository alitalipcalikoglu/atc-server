// The form of the outgoing traffic: what it refuses, and what it hands on.
import type { RequestEvent } from '@sveltejs/kit';
import { beforeEach, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => [] as unknown[][]);
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
vi.mock('./limits.js', async (actual) => ({
	...(await actual<typeof import('./limits.js')>()),
	hasRecord: (_kind: string, id: string) => id === 'blog',
	saveLimit: (...args: unknown[]) => Promise.resolve(void kept.push(args))
}));
const { egressAction, reachAction } = await import('./actions.js');

const send = (fields: Record<string, string>, action = egressAction('stack')) =>
	action({
		request: new Request('http://panel.test', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		locals: { user: { username: 'admin' } },
		getClientAddress: () => '203.0.113.1'
	} as unknown as RequestEvent);

beforeEach(() => void (kept.length = 0));

it('takes a line for each destination, and each only once', async () => {
	const allow = 'api.example.test\r\n\n 10.0.0.0/8 , API.example.test';
	expect(await send({ id: 'blog', limited: 'true', allow })).toMatchObject({ ok: true });
	expect(kept).toEqual([['stack', 'blog', 'egress', ['api.example.test', '10.0.0.0/8']]]);
});

it('names the line it does not understand and keeps nothing', async () => {
	const r = await send({
		id: 'blog',
		limited: 'true',
		allow: 'api.example.test\nhttps://x.test/a'
	});
	expect(r).toMatchObject({
		ok: false,
		fieldErrors: { allow: expect.stringContaining('https://x.test/a') as string }
	});
	expect(await send({ id: 'gone', limited: 'true' })).toMatchObject({ ok: false });
	expect(await send({ id: 'blog', limited: 'true', allow: 'a.test\n'.repeat(201) })).toMatchObject({
		ok: false
	});
	expect(kept).toEqual([]);
});

it('opens everything again when the switch is off, whatever the lines say', async () => {
	expect(await send({ id: 'blog', limited: 'false', allow: 'not a line !' })).toMatchObject({
		ok: true
	});
	expect(kept).toEqual([['stack', 'blog', 'egress', null]]);
});

it('takes the picked services and the written ports, and refuses what is no port', async () => {
	const reach = reachAction('stack');
	const given = 'db:shop,app:blog,nonsense,db:shop';
	expect(
		await send({ id: 'blog', limited: 'true', given, ports: '6379, 11211' }, reach)
	).toMatchObject({ ok: true });
	expect(kept).toEqual([
		['stack', 'blog', 'reach', ['db:shop', 'app:blog', 'port:6379', 'port:11211']]
	]);
	expect(await send({ id: 'blog', limited: 'true', ports: '6379, 70000' }, reach)).toMatchObject({
		ok: false,
		fieldErrors: { ports: expect.stringContaining('70000') as string }
	});
	expect(await send({ id: 'blog', limited: 'false', ports: 'x' }, reach)).toMatchObject({
		ok: true
	});
	expect(kept.at(-1)).toEqual(['stack', 'blog', 'reach', null]);
});
