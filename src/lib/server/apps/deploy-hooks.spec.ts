import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '#lib/server/db/index.js';
import { resumeQueueOnBoot } from '#lib/server/platform/job-queue.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	started: [] as { target: string; id: string; actor: string }[],
	running: new Set<string>(),
	audits: [] as string[],
	finished: [] as ((job: { kind: string }) => void)[]
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64')
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string) => state.audits.push(action)
}));
vi.mock('#lib/server/apps/deploy-jobs.js', () => ({
	deployJobKind: (target: string, id: string) => `deploy:${target}:${id}`,
	startDeploy: (target: string, id: string, opts: { actor: string }) => {
		state.started.push({ target, id, actor: opts.actor });
		state.running.add(`deploy:${target}:${id}`);
		return { id: 'job' };
	}
}));
vi.mock('#lib/server/platform/jobs.js', () => ({
	JobConflictError: class extends Error {},
	runningJob: (kind: string) => (state.running.has(kind) ? { kind } : undefined),
	jobHooks: { finished: state.finished }
}));

import { deploy, deployHook, site } from '#lib/server/db/schema.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import {
	disableHook,
	enableHook,
	getHookFor,
	hookSecret,
	leaveRepository,
	parseEvent,
	receiveHook,
	rotateSecret,
	verifySignature
} from './deploy-hooks.js';
import { answerHook, HOOK_BODIES_MAX } from '#lib/server/apps/deploy-hook-answer.js';
import { readCapped } from '#lib/server/platform/read-capped.js';
import { testDb } from '#lib/server/db/db-testing.js';

const COMMIT = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const sign = (body: string, secret: string) =>
	'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
const push = (branch: string, after = COMMIT) =>
	JSON.stringify({ ref: `refs/heads/${branch}`, after, deleted: false, commits: [] });

let ip = 0;
function call(id: string, body: string, headers: Record<string, string>) {
	// each call from its own address, so the failed-signature lock of one test does not leak
	return receiveHook(id, new Headers(headers), Buffer.from(body), `10.0.0.${++ip}`);
}

function githubPush(id: string, secret: string, body: string) {
	return call(id, body, {
		'x-github-event': 'push',
		'x-hub-signature-256': sign(body, secret),
		'content-type': 'application/json'
	});
}

beforeEach(() => {
	state.db = testDb();
	state.started.length = 0;
	state.running.clear();
	state.audits.length = 0;
	const row = createSite(
		siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }),
		state.db
	);
	state.db
		.update(site)
		.set({
			source: JSON.stringify({ kind: 'git', url: 'https://example.test/blog.git', branch: 'main' })
		})
		.where(eq(site.id, row.id))
		.run();
});

describe('verifySignature', () => {
	const body = Buffer.from('{"a":1}');
	const secret = 's3cret';
	const mac = createHmac('sha256', secret).update(body).digest('hex');

	it('accepts GitHub, Gitea and GitLab signatures made with the secret', () => {
		expect(
			verifySignature(body, secret, new Headers({ 'x-hub-signature-256': `sha256=${mac}` }))
		).toBe(true);
		expect(verifySignature(body, secret, new Headers({ 'x-gitea-signature': mac }))).toBe(true);
		expect(verifySignature(body, secret, new Headers({ 'x-gitlab-token': secret }))).toBe(true);
	});

	it('refuses another secret, another body, a malformed or a missing signature', () => {
		expect(
			verifySignature(body, 'other', new Headers({ 'x-hub-signature-256': `sha256=${mac}` }))
		).toBe(false);
		expect(
			verifySignature(
				Buffer.from('{}'),
				secret,
				new Headers({ 'x-hub-signature-256': `sha256=${mac}` })
			)
		).toBe(false);
		expect(verifySignature(body, secret, new Headers({ 'x-hub-signature-256': mac }))).toBe(false);
		expect(verifySignature(body, secret, new Headers({ 'x-hub-signature-256': 'sha256=zz' }))).toBe(
			false
		);
		expect(verifySignature(body, secret, new Headers({ 'x-gitlab-token': 'nope' }))).toBe(false);
		expect(verifySignature(body, secret, new Headers())).toBe(false);
	});
});

describe('parseEvent', () => {
	it('reads pushes of every provider, form bodies and branch deletes', () => {
		const json = { 'content-type': 'application/json' };
		expect(
			parseEvent(new Headers({ ...json, 'x-github-event': 'push' }), Buffer.from(push('main')))
		).toEqual({
			kind: 'push',
			branch: 'main',
			commit: COMMIT,
			deleted: false
		});
		expect(
			parseEvent(new Headers({ ...json, 'x-gitlab-event': 'Push Hook' }), Buffer.from(push('dev')))
		).toMatchObject({
			branch: 'dev'
		});
		const form = `payload=${encodeURIComponent(push('main'))}`;
		expect(
			parseEvent(
				new Headers({
					'content-type': 'application/x-www-form-urlencoded',
					'x-github-event': 'push'
				}),
				Buffer.from(form)
			)
		).toMatchObject({ kind: 'push', branch: 'main' });
		expect(
			parseEvent(
				new Headers({ ...json, 'x-gitea-event': 'push' }),
				Buffer.from(push('main', '0'.repeat(40)))
			)
		).toMatchObject({ deleted: true });
	});

	it('tells pings, tags, other events and broken bodies apart', () => {
		expect(parseEvent(new Headers({ 'x-github-event': 'ping' }), Buffer.from('{}'))).toEqual({
			kind: 'ping'
		});
		const tag = JSON.stringify({ ref: 'refs/tags/v1', after: COMMIT });
		expect(parseEvent(new Headers({ 'x-github-event': 'push' }), Buffer.from(tag))).toMatchObject({
			branch: null
		});
		expect(parseEvent(new Headers({ 'x-github-event': 'issues' }), Buffer.from('{}'))).toEqual({
			kind: 'other',
			name: 'issues'
		});
		expect(parseEvent(new Headers({ 'x-github-event': 'push' }), Buffer.from('{'))).toEqual({
			kind: 'other',
			name: 'invalid'
		});
	});
});

describe('receiveHook', () => {
	it('starts a deploy for a signed push to the deployed branch', () => {
		const { row, secret } = enableHook('site', 'blog');
		const reply = githubPush(row.id, secret, push('main'));
		expect(reply).toEqual({ status: 202, body: { result: 'started' } });
		expect(state.started).toEqual([{ target: 'site', id: 'blog', actor: 'auto-deploy' }]);
		expect(getHookFor('site', 'blog')).toMatchObject({ lastResult: 'started', lastCommit: COMMIT });
		expect(state.audits).toEqual(['deploy.auto.started']);
	});

	it('refuses a bad signature and an unknown id alike, and locks the address out', () => {
		const { row } = enableHook('site', 'blog');
		const body = push('main');
		const bad = { 'x-github-event': 'push', 'x-hub-signature-256': sign(body, 'wrong') };
		expect(call(row.id, body, bad).status).toBe(401);
		expect(call('unknown-id-0000000000', body, bad).status).toBe(401);
		for (let i = 0; i < 10; i++)
			receiveHook(row.id, new Headers(bad), Buffer.from(body), '10.9.9.9');
		expect(receiveHook(row.id, new Headers(bad), Buffer.from(body), '10.9.9.9').status).toBe(429);
		expect(state.started).toEqual([]);
	});

	it('ignores other branches and deleted branches, and skips a commit already deployed', () => {
		const { row, secret } = enableHook('site', 'blog');
		expect(githubPush(row.id, secret, push('feature')).body.result).toBe('ignored');
		state
			.db!.insert(deploy)
			.values({
				targetKind: 'site',
				targetId: 'blog',
				kind: 'git',
				status: 'ok',
				actor: 'admin',
				startedAt: new Date().toISOString(),
				commit: COMMIT
			})
			.run();
		expect(githubPush(row.id, secret, push('main')).body.result).toBe('skipped');
		expect(githubPush(row.id, secret, push('main', '0'.repeat(40))).body.result).toBe('ignored');
		expect(state.started).toEqual([]);
	});

	it('queues a push that arrives during a deploy and deploys again when it ends', () => {
		const { row, secret } = enableHook('site', 'blog');
		expect(githubPush(row.id, secret, push('main')).body.result).toBe('started');
		expect(githubPush(row.id, secret, push('main', OTHER)).body.result).toBe('queued');
		expect(state.started).toHaveLength(1);
		state.running.clear();
		for (const fn of state.finished) fn({ kind: 'deploy:site:blog' });
		expect(state.started).toHaveLength(2);
		// the queue holds a target once, and an ended job without a queued push starts nothing
		state.running.clear();
		for (const fn of state.finished) fn({ kind: 'deploy:site:blog' });
		expect(state.started).toHaveLength(2);
	});

	// regression: every signed call counted towards the limit, pings and other branches too;
	// in a busy repository the push of the watched branch got 429 and was never sent again
	it('counts only pushes that would deploy, and holds one over the limit instead of losing it', () => {
		vi.useFakeTimers();
		try {
			const { row, secret } = enableHook('site', 'blog');
			for (let i = 0; i < 40; i++)
				expect(githubPush(row.id, secret, push(`feature-${i}`)).status).toBe(202);
			expect(githubPush(row.id, secret, push('main')).body.result).toBe('started');
			// the deploy ends at once every time: thirty starts in a minute are the limit
			for (let i = 1; i < 30; i++) {
				state.running.clear();
				for (const fn of state.finished) fn({ kind: 'deploy:site:blog' });
				expect(githubPush(row.id, secret, push('main', `${i}`.padStart(40, 'c'))).body.result).toBe(
					'started'
				);
			}
			state.running.clear();
			for (const fn of state.finished) fn({ kind: 'deploy:site:blog' });
			expect(state.started).toHaveLength(30);
			const over = githubPush(row.id, secret, push('main', OTHER));
			expect(over).toMatchObject({ status: 202, body: { result: 'queued' } });
			expect(state.started).toHaveLength(30);
			// when the limit opens the push that waited is deployed
			vi.advanceTimersByTime(61_000);
			expect(state.started).toHaveLength(31);
		} finally {
			vi.useRealTimers();
		}
	});

	// regression: queued pushes lived in memory and a panel restart lost them
	it('deploys a push that waited for a running deploy after a panel restart', () => {
		const { row, secret } = enableHook('site', 'blog');
		expect(githubPush(row.id, secret, push('main')).body.result).toBe('started');
		expect(githubPush(row.id, secret, push('main', OTHER)).body.result).toBe('queued');
		// the panel stops: the running deploy is gone, the queued push is in the database
		state.running.clear();
		expect(resumeQueueOnBoot()).toBe(1);
		expect(state.started.map((s) => s.id)).toEqual(['blog', 'blog']);
		expect(resumeQueueOnBoot()).toBe(0);
	});

	it('answers pings and refuses targets without a git source', () => {
		const { row, secret } = enableHook('site', 'blog');
		const ping = '{"zen":"hi"}';
		expect(
			call(row.id, ping, { 'x-github-event': 'ping', 'x-hub-signature-256': sign(ping, secret) })
		).toEqual({
			status: 200,
			body: { result: 'pong' }
		});
		state
			.db!.update(site)
			.set({ source: JSON.stringify({ kind: 'archive' }) })
			.where(eq(site.id, 'blog'))
			.run();
		expect(githubPush(row.id, secret, push('main')).status).toBe(409);
	});
});

describe('hook storage', () => {
	it('keeps one hook per target, renews the secret and forgets it when turned off', () => {
		const first = enableHook('site', 'blog');
		const again = enableHook('site', 'blog');
		expect(again.row.id).toBe(first.row.id);
		expect(first.secret).toHaveLength(43);
		// stored encrypted, never as given
		expect(first.row.secretEnc).not.toContain(first.secret);
		const renewed = rotateSecret('site', 'blog');
		expect(renewed).not.toBe(first.secret);
		expect(hookSecret(getHookFor('site', 'blog')!)).toBe(renewed);
		// the old secret no longer opens it
		expect(githubPush(first.row.id, first.secret, push('main')).status).toBe(401);
		disableHook('site', 'blog');
		expect(getHookFor('site', 'blog')).toBeUndefined();
	});
});

describe('readCapped', () => {
	it('reads up to the cap and refuses larger bodies', async () => {
		const req = (body: string) => new Request('http://x/', { method: 'POST', body });
		expect((await readCapped(req('hello'), 10))?.toString()).toBe('hello');
		expect(await readCapped(req('x'.repeat(11)), 10)).toBeNull();
		// thrown away as it comes: the same answers, nothing held
		expect((await readCapped(req('hello'), 10, false))?.length).toBe(0);
		expect(await readCapped(req('x'.repeat(11)), 10, false)).toBeNull();
	});
});

// regression: the body (up to 2 MB) was read into memory before the lock of the address and
// the id were looked at, for as many calls at once as there were connections
describe('a call before its body is read', () => {
	/** A body that says how much of it was asked for, and ends when told to. */
	function slow(text: string) {
		const state = { pulled: 0, end: () => undefined as void };
		const body = new ReadableStream<Uint8Array>(
			{
				pull(c) {
					state.pulled++;
					if (state.pulled === 1) return c.enqueue(new TextEncoder().encode(text));
					return new Promise<void>((done) => {
						state.end = () => {
							c.close();
							done();
						};
					});
				}
			},
			{ highWaterMark: 0 }
		);
		return { state, body };
	}
	const request = (body: BodyInit, headers: Record<string, string> = {}) =>
		new Request('http://panel.test/hooks/deploy/x', {
			method: 'POST',
			body,
			headers,
			duplex: 'half'
		} as RequestInit);
	const bad = (body: string) => ({
		'x-github-event': 'push',
		'x-hub-signature-256': sign(body, 'wrong')
	});

	// regression: a device on IPv6 has a whole /64 to itself, and every address in it counted anew
	it('counts an IPv6 network as one address', async () => {
		const { row } = enableHook('site', 'blog');
		const text = push('main');
		for (let i = 0; i < 10; i++)
			await answerHook(row.id, request(text, bad(text)), `2001:db8:5:6::${i + 1}`);
		const said = await answerHook(row.id, request(text, bad(text)), '2001:db8:5:6:7::9');
		expect(said.status).toBe(429);
	});

	it('answers a locked address without reading a byte', async () => {
		const { row } = enableHook('site', 'blog');
		const text = push('main');
		for (let i = 0; i < 10; i++) await answerHook(row.id, request(text, bad(text)), '10.7.7.7');
		const { state, body } = slow(text);
		const answer = await answerHook(row.id, request(body, bad(text)), '10.7.7.7');
		expect(answer).toMatchObject({ status: 429, body: { error: 'too many failed attempts' } });
		expect(answer.body.retryAfter).toBeGreaterThan(0);
		expect(state.pulled).toBe(0);
	});

	it('keeps nothing of a call to a hook that is not there, and answers it like a bad signature', async () => {
		const { row } = enableHook('site', 'blog');
		const text = push('main');
		const known = await answerHook(row.id, request(text, bad(text)), '10.7.8.1');
		const { state, body } = slow(text);
		const pending = answerHook('unknown-id-0000000000', request(body, bad(text)), '10.7.8.2');
		// not before the body ended: an early answer would tell which ids exist
		const first = await Promise.race([pending, new Promise((r) => setTimeout(r, 30, 'waiting'))]);
		expect(first).toBe('waiting');
		state.end();
		expect(await pending).toEqual(known);
		expect(known).toEqual({ status: 401, body: { error: 'invalid signature' } });
		// as large as a known one may be, and no larger
		const large = 'x'.repeat(2 * 1024 * 1024 + 1);
		expect((await answerHook('unknown-id-0000000000', request(large), '10.7.8.3')).status).toBe(
			413
		);
		expect((await answerHook(row.id, request(large), '10.7.8.4')).status).toBe(413);
		// and it counts against the address like a bad signature
		for (let i = 0; i < 10; i++)
			await answerHook('unknown-id-0000000000', request(text, bad(text)), '10.7.8.5');
		expect((await answerHook(row.id, request(text, bad(text)), '10.7.8.5')).status).toBe(429);
	});

	it('holds no more bodies at once than its bound, and takes the next when one ended', async () => {
		const { row, secret } = enableHook('site', 'blog');
		const text = push('main');
		const good = { 'x-github-event': 'push', 'x-hub-signature-256': sign(text, secret) };
		const open = Array.from({ length: HOOK_BODIES_MAX }, (_, i) => {
			const { state, body } = slow(text);
			return { state, answer: answerHook(row.id, request(body, good), `10.7.9.${i}`) };
		});
		await new Promise((r) => setTimeout(r, 20));
		const over = slow(text);
		expect(await answerHook(row.id, request(over.body, good), '10.7.9.100')).toEqual({
			status: 429,
			body: { error: 'too many requests', retryAfter: 5 }
		});
		expect(over.state.pulled).toBe(0);
		// a hook that is not there waits in no line: its body is not held
		const stranger = slow(text);
		const strange = answerHook('unknown-id-0000000000', request(stranger.body), '10.7.9.101');
		await new Promise((r) => setTimeout(r, 20));
		expect(stranger.state.pulled).toBeGreaterThan(0);
		stranger.state.end();
		expect((await strange).status).toBe(401);
		for (const o of open) o.state.end();
		expect((await Promise.all(open.map((o) => o.answer))).map((a) => a.status)).toContain(202);
		expect((await answerHook(row.id, request(text, good), '10.7.9.102')).status).not.toBe(429);
	});
});

// regression: when the webhook in the old repository could not be removed nobody was told,
// and its number stayed on the record, to be looked for in the new repository later
describe('a source that moves to another repository', () => {
	const before = { kind: 'git', url: 'https://github.com/acme/old.git', branch: 'main' } as never;

	it('says nothing when the webhook of the old repository went', async () => {
		enableHook('site', 'blog');
		expect(
			await leaveRepository('site', 'blog', before, state.db!, () => Promise.resolve())
		).toBeNull();
	});

	it('warns with the repository when it stays, and forgets its number', async () => {
		const { row } = enableHook('site', 'blog');
		state.db!.update(deployHook).set({ githubHookId: 77 }).where(eq(deployHook.id, row.id)).run();
		const warning = await leaveRepository('site', 'blog', before, state.db!, () =>
			Promise.reject(new Error('GitHub answered 502'))
		);
		expect(warning).toContain('https://github.com/acme/old.git');
		expect(warning).toContain('GitHub answered 502');
		expect(getHookFor('site', 'blog')?.githubHookId).toBeNull();
	});
});
