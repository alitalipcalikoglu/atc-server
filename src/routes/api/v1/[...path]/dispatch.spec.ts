import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

const state = vi.hoisted(
	(): {
		db: Db | null;
		agent: Error | null;
		answers: Record<string, unknown>;
		asked: string[];
	} => ({
		asked: [],
		db: null,
		agent: null,
		answers: {}
	})
);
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
			call: (op: string) => {
				state.asked.push(op);
				return op in state.answers
					? Promise.resolve(state.answers[op])
					: Promise.reject(state.agent ?? new Error(`no agent in this test: ${op}`));
			}
		}
	};
});

const { agentHooks } = await import('#lib/server/agent/hooks.js');
const { AgentError } = await import('#lib/shared/agent/protocol.js');
const { appInput } = await import('#lib/server/apps/app-input.js');
const { createApp } = await import('#lib/server/apps/apps.js');
const { createSite, siteInput } = await import('#lib/server/sites/sites.js');
const { createDatabase, databaseInput } = await import('#lib/server/databases/rows.js');
const { GET, POST } = await import('./+server.js');
const { ENDPOINTS } = await import('./endpoints.js');
const { setSource } = await import('#lib/server/panel/updates.js');
const { startAnyJob } = await import('#lib/server/platform/jobs.js');
const uptime = await import('../../uptime/[id]/+server.js');

const ALL = [
	'apps:write',
	'sites:write',
	'docker:write',
	'jobs:read',
	'server:write',
	'services:write',
	'backups:write',
	'alerts:read',
	'databases:read',
	'databases:write'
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
			user: { id: 1, username: 'API: test', totpEnabled: false, role: 'admin' },
			session: null
		},
		getClientAddress: () => '192.0.2.1'
	} as unknown as RequestEvent;
	const answer = await (method === 'GET' ? GET : POST)(event);
	return [answer.status, await answer.json()];
}

beforeEach(() => {
	state.agent = null;
	state.answers = {};
	state.db = testDb();
});

describe('REST API v1: what it answers', () => {
	// the document is made of these schemas: a field one of them does not know is one nobody was told of
	it('answers every reading endpoint with what its document says, field by field', async () => {
		const app = createApp(
			appInput.parse({ name: 'Shop', source: { kind: 'archive' }, script: 'index.js' }),
			state.db!
		);
		const site = createSite(
			siteInput.parse({
				name: 'shown',
				domains: 'shown.test',
				kind: 'proxy',
				upstream: '127.0.0.1:4010'
			}),
			state.db!
		);
		const job = startAnyJob('test.api', (emit) => {
			emit('a line');
			return Promise.resolve();
		});
		await vi.waitFor(() => expect(job.status).toBe('ok'));
		state.answers['docker.containers'] = { containers: [] };
		state.answers['docker.container.inspect'] = { state: 'running' };
		state.answers['service.list'] = {
			services: [{ name: 'a@b.service', description: 'A', active: 'active', enabled: 'enabled' }]
		};
		const ids: Record<string, string> = { apps: app.id, sites: site.id, jobs: job.id };
		const database = createDatabase(
			databaseInput.parse({ name: 'Shop', engine: 'postgres' }),
			state.db!
		);
		ids.databases = database.id;
		ids.witness = 'aaaaaaaaaa';
		// what answers with a file has a test of its own
		for (const e of ENDPOINTS.filter(
			(x) => x.method === 'GET' && !/\{(piece|base)\}/.test(x.path)
		)) {
			const path = e.path.slice(1);
			const [status, body] = await ask('GET', path.replace('{id}', ids[path.split('/')[0]] ?? ''));
			expect(status, `${path} ${JSON.stringify(body)}`).toBe(200);
			expect(e.response.parse(body), path).toEqual(body);
			if (Array.isArray(body) && path !== 'containers' && path !== 'alerts')
				expect(body.length, path).toBeGreaterThan(0);
		}
	});
});

// regression: every call asked the engine about every container; a program that looked often kept it busy
it('reads the containers once for everyone who asks at the same time', async () => {
	agentHooks.done.forEach((done) => done('docker.container.action'));
	state.answers['docker.containers'] = { containers: [] };
	state.asked = [];
	await Promise.all(Array.from({ length: 20 }, () => ask('GET', 'containers')));
	expect(state.asked).toEqual(['docker.containers']);
});

describe('REST API v1: a server that is run from another one', () => {
	const posts = () => state.asked.filter((op) => op === 'panel.update.start');
	beforeEach(() => {
		vi.stubEnv('ATC_E2E_FAKE_STATS', '1');
		state.asked = [];
	});
	afterEach(() => vi.unstubAllEnvs());

	it('says what the key may, and refuses a version that is not the newest one', async () => {
		expect((await ask('GET', 'server'))[1]).toMatchObject({ scopes: ALL });
		expect(await ask('POST', 'server/update', '', { version: '9.9.8' })).toEqual([
			409,
			{ error: 'other_version' }
		]);
		setSource({ repo: 'e2e/uptodate', includePrerelease: false, autoCheck: true }, state.db!);
		expect(await ask('POST', 'server/update')).toEqual([409, { error: 'up_to_date' }]);
		expect(posts()).toEqual([]);
	});

	it('stops a service by its name, and never the panel itself', async () => {
		state.answers['service.action'] = { active: 'inactive', enabled: 'enabled' };
		expect((await ask('POST', 'services/a@b.service/stop'))[0]).toBe(200);
		state.asked = [];
		expect((await ask('POST', 'services/atc-panel.service/stop'))[0]).toBe(400);
		// regression: without its suffix the panel's own name passed, and so did the end of the server
		for (const unit of ['atc-panel', 'nginx', 'poweroff.target', 'a.timer'])
			expect(await ask('POST', `services/${unit}/stop`), unit).toEqual([
				400,
				{ error: 'invalid_path' }
			]);
		expect(state.asked).toEqual([]);
		expect(await ask('POST', 'services/a b/stop')).toEqual([400, { error: 'invalid_path' }]);
	});
});

describe('REST API v1: what an address names', () => {
	// regression: the name was decoded a second time, `%25` ended as a 500 with a line in the log
	it('takes a name as SvelteKit decoded it, and none with other characters', async () => {
		expect(await ask('GET', 'apps/%')).toEqual([400, { error: 'invalid_path' }]);
		expect(await ask('GET', 'apps/%2F')).toEqual([400, { error: 'invalid_path' }]);
		expect(await ask('GET', 'jobs/a b')).toEqual([400, { error: 'invalid_path' }]);
		expect(await ask('GET', 'apps/no-such.app_1')).toEqual([404, { error: 'app not found' }]);
	});

	// regression: a write to a name that does not exist answered 403 "forbidden"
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

	// regression: a parameter nobody knows was passed over in silence
	it('refuses a parameter the endpoint does not name', async () => {
		expect(await ask('GET', 'jobs/abc', '?after=1&x=1')).toEqual([400, { error: 'invalid_query' }]);
		expect(await ask('GET', 'apps/abc', '?x=1')).toEqual([400, { error: 'invalid_query' }]);
		expect(await ask('GET', 'sites', '?limit=5&page=2')).toEqual([400, { error: 'invalid_query' }]);
		expect((await ask('GET', 'sites', '?limit=5'))[0]).toBe(200);
	});
});

describe('REST API v1: what a request carries', () => {
	// regression: an endpoint that names no body took any field in silence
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

	// regression: a repository nobody knows was left out and the backup went to the rest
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

	// regression: 400 for each of them, as if the request had been wrong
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
