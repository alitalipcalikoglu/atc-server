import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted((): { db: Db | null; agent: Error | null } => ({ db: null, agent: null }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

vi.mock('#lib/server/agent/client.js', async (orig) => {
	const real = await orig<typeof import('#lib/server/agent/client.js')>();
	return {
		...real,
		agent: {
			...real.agent,
			call: () => Promise.reject(state.agent ?? new Error('no agent in this test'))
		}
	};
});

const { AgentError } = await import('#lib/shared/agent/protocol.js');
const { appInput, createApp } = await import('#lib/server/apps/apps.js');
const { createDb, runMigrations } = await import('#lib/server/db/index.js');
const { createSite, siteInput } = await import('#lib/server/sites/sites.js');
const { GET, POST } = await import('./+server.js');
const uptime = await import('../../uptime/[id]/+server.js');

const ALL = [
	'apps:write',
	'sites:write',
	'docker:write',
	'jobs:read',
	'server:read',
	'backups:write'
];

/** The request as the hook hands it over: the key is checked, the path decoded once by SvelteKit. */
async function ask(
	method: 'GET' | 'POST',
	path: string,
	query = '',
	body?: unknown
): Promise<[number, unknown]> {
	const url = new URL(`https://panel.test/api/v1/${encodeURI(path)}${query}`);
	const event = {
		params: { path },
		url,
		request: new Request(url, {
			method,
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		}),
		locals: {
			apiKey: { id: 'k', name: 'test', scopes: ALL },
			user: { id: 1, username: 'API: test', totpEnabled: false },
			session: null
		},
		getClientAddress: () => '192.0.2.1'
	} as unknown as RequestEvent;
	const answer = await (method === 'GET' ? GET : POST)(event);
	return [answer.status, await answer.json()];
}

beforeEach(() => {
	state.agent = null;
	state.db = createDb(':memory:');
	runMigrations(state.db);
});

describe('REST API v1: what an address names', () => {
	// audit 2026-12-23: the name was decoded a second time, `%25` ended as a 500 with a line in the log
	it('takes a name as SvelteKit decoded it, and none with other characters', async () => {
		expect(await ask('GET', 'apps/%')).toEqual([400, { error: 'invalid_path' }]);
		expect(await ask('GET', 'apps/%2F')).toEqual([400, { error: 'invalid_path' }]);
		expect(await ask('GET', 'jobs/a b')).toEqual([400, { error: 'invalid_path' }]);
		expect(await ask('GET', 'apps/no-such.app_1')).toEqual([404, { error: 'app not found' }]);
	});

	// audit 2026-12-23: a write to a name that does not exist answered 403 "forbidden"
	it('says "not found" for a write to an app or a site that is not there', async () => {
		for (const action of ['start', 'stop', 'restart', 'reload', 'deploy'])
			expect(await ask('POST', `apps/no-such/${action}`), action).toEqual([
				404,
				{ error: 'app not found' }
			]);
		expect(await ask('POST', 'sites/no-such/deploy')).toEqual([404, { error: 'site not found' }]);
	});

	it('says that only a static site is deployed as a site', async () => {
		const row = createSite(
			siteInput.parse({
				name: 'proxied',
				domains: 'proxied.test',
				kind: 'proxy',
				upstream: '127.0.0.1:4010'
			}),
			state.db!
		);
		expect(await ask('POST', `sites/${row.id}/deploy`)).toEqual([
			409,
			{ error: 'not_a_static_site' }
		]);
	});

	// audit 2026-12-23: a parameter nobody knows was passed over in silence
	it('refuses a parameter the endpoint does not name', async () => {
		expect(await ask('GET', 'jobs/abc', '?after=1&x=1')).toEqual([400, { error: 'invalid_query' }]);
		expect(await ask('GET', 'apps/abc', '?x=1')).toEqual([400, { error: 'invalid_query' }]);
		expect(await ask('GET', 'sites', '?limit=5&page=2')).toEqual([400, { error: 'invalid_query' }]);
		expect((await ask('GET', 'sites', '?limit=5'))[0]).toBe(200);
	});
});

describe('REST API v1: what a request carries', () => {
	// audit 2026-12-23: an endpoint that names no body took any field in silence
	it('refuses a field of an endpoint that takes no body', async () => {
		const [status, answer] = await ask('POST', 'apps/no-such/start', '', { force: true });
		expect(status).toBe(400);
		expect(answer).toMatchObject({ error: 'invalid_body' });
		// with nothing in it, the request gets to its handler as before
		expect(await ask('POST', 'apps/no-such/start', '', {})).toEqual([
			404,
			{ error: 'app not found' }
		]);
	});

	// audit 2026-12-23: a repository nobody knows was left out and the backup went to the rest
	it('refuses a backup to a repository that is not there, and names it', async () => {
		const [status, answer] = await ask('POST', 'backups/run', '', { repos: ['no-such-repo'] });
		expect(status).toBe(400);
		expect(answer).toEqual({
			error: 'invalid_body',
			fieldErrors: { repos: 'unknown repositories: no-such-repo' }
		});
	});
});

describe('REST API v1: why something failed', () => {
	const failures = [
		[new AgentError('exec_failed', 'gone', { unreachable: true }), 502, 'unreachable'],
		[new AgentError('timeout', 'slow'), 504, 'timeout'],
		[new AgentError('conflict', 'in use'), 409, 'conflict']
	] as const;

	// audit 2026-12-26: 400 for each of them, as if the request had been wrong
	it.each(failures)('answers %s of an app with its own status', async (err, status, reason) => {
		const row = createApp(
			appInput.parse({ name: 'Shop', source: { kind: 'archive' }, script: 'index.js' }),
			state.db!
		);
		state.agent = err;
		const [got, body] = await ask('POST', `apps/${row.id}/stop`);
		expect(got).toBe(status);
		expect(body).toMatchObject({ reason });
	});

	it.each(failures)('and of a container it could not look up', async (err, status, reason) => {
		state.agent = err;
		const [got, body] = await ask('POST', 'containers/web/stop');
		expect(got).toBe(status);
		expect(body).toMatchObject({ reason });
	});
});

describe('the history of an uptime check', () => {
	it('answers 404 for a name with a percent sign, as for any unknown one', () => {
		const event = {
			params: { id: '%' },
			url: new URL('https://panel.test/api/uptime/%25'),
			locals: { session: { sudoUntil: null }, user: { id: 1 } }
		} as unknown as Parameters<typeof uptime.GET>[0];
		expect(() => uptime.GET(event)).toThrowError(expect.objectContaining({ status: 404 }));
	});
});
