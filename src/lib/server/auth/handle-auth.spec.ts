// The guard every request passes, one line a branch (before: it was reached only through
// the browser tests, and nobody could say which of its answers they saw).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({ db: null as Db | null, secure: false, done: true }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		get SESSION_SECURE() {
			return state.secure;
		}
	}
}));
vi.mock('#lib/server/auth/users.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/auth/users.js')>()),
	isSetupDone: () => state.done
}));

import { handleAuth } from './handle-auth.js';
import {
	createSession,
	deleteSession,
	hashToken,
	HOST_SESSION_COOKIE,
	SESSION_COOKIE
} from './sessions.js';
import { user } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';

const HOME = '10.0.0.1';
type Asked = {
	method?: string;
	headers?: Record<string, string>;
	cookies?: Record<string, string>;
	from?: string;
	/** The route SvelteKit found for the address. */
	route?: string | null;
	/** What the page behind the guard answers. */
	answer?: () => Response;
};
/** Sends one request through the guard: its answer, and what it left on the request and in the browser. */
async function ask(path: string, asked: Asked = {}) {
	const { method = 'GET', headers = {}, from = HOME } = asked;
	const jar = new Map(Object.entries(asked.cookies ?? {}));
	const locals = {} as App.Locals;
	const url = new URL(path, 'http://panel.test');
	const event = {
		url,
		locals,
		request: new Request(url, { method, headers }),
		route: { id: asked.route ?? '/(app)' },
		isDataRequest: false,
		getClientAddress: () => from,
		cookies: {
			get: (n: string) => jar.get(n),
			set: (n: string, v: string) => void jar.set(n, v),
			delete: (n: string) => void jar.delete(n)
		}
	} as unknown as RequestEvent;
	let reached = false;
	const response = await handleAuth({
		event,
		resolve: () => {
			reached = true;
			return Promise.resolve(asked.answer?.() ?? new Response('page'));
		}
	});
	return { response, reached, jar, locals, to: response.headers.get('location') };
}

let session: ReturnType<typeof createSession>;
const signedIn = () => ({ [SESSION_COOKIE]: session.token });

beforeEach(() => {
	Object.assign(state, { db: testDb(), secure: false, done: true });
	const now = new Date().toISOString();
	const u = state
		.db!.insert(user)
		.values({ username: 'admin', passwordHash: 'x', createdAt: now, updatedAt: now })
		.returning()
		.get();
	session = createSession(u.id, { ip: HOME, userAgent: 'test' });
});

describe('without a session', () => {
	it('leads a page to the sign-in, which comes back to it', async () => {
		const r = await ask('/apps?status=stopped');
		expect(r.response.status).toBe(303);
		expect(new URL(r.to!, 'http://x').searchParams.get('next')).toBe('/apps?status=stopped');
		expect(r.reached).toBe(false);
	});

	it('refuses an API call with a plain 401, a page would be read as its answer', async () => {
		const r = await ask('/api/files/list');
		expect(r.response.status).toBe(401);
		expect(await r.response.json()).toEqual({ error: 'unauthorized' });
	});

	it('answers a form the page itself sent as the page reads it, a plain one with a redirect', async () => {
		const origin = 'http://panel.test';
		const own = await ask('/apps', {
			method: 'POST',
			headers: { origin, 'x-sveltekit-action': 'true' }
		});
		expect(own.response.status).toBe(200);
		expect(await own.response.json()).toMatchObject({ type: 'redirect', status: 303 });
		const plain = await ask('/apps', { method: 'POST', headers: { origin } });
		expect(plain.response.status).toBe(303);
	});

	it('lets the public pages through and leads all others to the wizard before the first user', async () => {
		expect((await ask('/login')).reached).toBe(true);
		state.done = false;
		expect((await ask('/apps')).to).toMatch(/\/setup$/);
	});

	it('takes the cookie of an ended session out of the browser', async () => {
		const cookies = signedIn();
		deleteSession(hashToken(session.token));
		const r = await ask('/apps', { cookies });
		expect(r.jar.has(SESSION_COOKIE)).toBe(false);
		expect(r.locals.user).toBeNull();
	});
});

describe('with a session', () => {
	it('goes on with who asks, and has no use for the sign-in page', async () => {
		const r = await ask('/apps', { cookies: signedIn() });
		expect(r.reached).toBe(true);
		expect(r.locals.user?.username).toBe('admin');
		const login = await ask('/login', { cookies: signedIn() });
		expect([login.reached, login.response.status]).toEqual([false, 303]);
	});

	it('counts over plain http only where it was opened, and keeps its cookie for there', async () => {
		const r = await ask('/apps', { cookies: signedIn(), from: '10.0.0.2' });
		expect(r.reached).toBe(false);
		expect(r.jar.has(SESSION_COOKIE)).toBe(true);
		state.secure = true;
		const secure = await ask('/apps', {
			cookies: { [HOST_SESSION_COOKIE]: session.token },
			from: '10.0.0.2'
		});
		expect(secure.reached).toBe(true);
	});

	it('is not taken over https under the name plain http gives it', async () => {
		state.secure = true;
		expect((await ask('/apps', { cookies: signedIn() })).reached).toBe(false);
	});

	it('refuses what another site sends in its name', async () => {
		const r = await ask('/api/files/rename', {
			method: 'POST',
			cookies: signedIn(),
			headers: { origin: 'http://elsewhere.test', 'content-type': 'application/json' }
		});
		expect([r.response.status, r.reached]).toEqual([403, false]);
	});

	it('hands an event stream on, and any other answer untouched', async () => {
		const stream = await ask('/api/live', {
			cookies: signedIn(),
			answer: () =>
				new Response('data: 1\n\n', { headers: { 'content-type': 'text/event-stream' } })
		});
		expect(stream.response.headers.get('content-type')).toBe('text/event-stream');
		expect(await stream.response.text()).toBe('data: 1\n\n');
		const page = new Response('page');
		expect((await ask('/apps', { cookies: signedIn(), answer: () => page })).response).toBe(page);
	});
});

it('leaves the REST API to its keys: a session opens nothing there', async () => {
	const r = await ask('/api/v1/apps', { cookies: signedIn() });
	expect([r.response.status, r.reached]).toEqual([401, false]);
});

describe('a read-only account', () => {
	beforeEach(() => {
		state.db!.update(user).set({ role: 'viewer' }).run();
	});
	const from = (path: string, route: string, asked: Asked = {}) =>
		ask(path, { cookies: signedIn(), route, ...asked });

	it('goes on where it may, and home from a page it may not open', async () => {
		expect((await from('/uptime', '/(app)/uptime')).reached).toBe(true);
		const r = await from('/mail', '/(app)/mail');
		expect(r.reached).toBe(false);
		expect(r.to).toMatch(/\/\?closed=1$/);
		expect((await from('/notifications', '/(app)/notifications')).to).toMatch(/\?tab=events$/);
	});

	it('gets an answer it can read for a form and for an endpoint', async () => {
		const headers = { origin: 'http://panel.test', 'x-sveltekit-action': 'true' };
		const form = await from('/apps?/create', '/(app)/apps', { method: 'POST', headers });
		expect(form.reached).toBe(false);
		expect(await form.response.json()).toMatchObject({ type: 'error', status: 403 });
		const api = await from('/api/jobs', '/api/jobs');
		expect(api.response.status).toBe(403);
		expect(api.reached).toBe(false);
	});

	it('opens no terminal', async () =>
		expect((await from('/api/terminal/auth', '/api/terminal/auth')).response.status).toBe(403));
});
