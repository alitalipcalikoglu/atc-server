import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, runMigrations } from './db/index.js';
import { resumeQueueOnBoot } from './job-queue.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	started: [] as { target: string; id: string; actor: string }[],
	running: new Set<string>(),
	audits: [] as string[],
	finished: [] as ((job: { kind: string }) => void)[]
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('./config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64')
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/audit.js', () => ({
	audit: (_actor: string, action: string) => state.audits.push(action)
}));
vi.mock('#lib/server/deploy-jobs.js', () => ({
	deployJobKind: (target: string, id: string) => `deploy:${target}:${id}`,
	startDeploy: (target: string, id: string, opts: { actor: string }) => {
		state.started.push({ target, id, actor: opts.actor });
		state.running.add(`deploy:${target}:${id}`);
		return { id: 'job' };
	}
}));
vi.mock('#lib/server/jobs.js', () => ({
	JobConflictError: class extends Error {},
	runningJob: (kind: string) => (state.running.has(kind) ? { kind } : undefined),
	jobHooks: { finished: state.finished }
}));

import { deploy, site } from './db/schema.js';
import { createSite, siteInput } from './sites.js';
import {
	disableHook,
	enableHook,
	getHookFor,
	hookSecret,
	parseEvent,
	readCapped,
	receiveHook,
	rotateSecret,
	verifySignature
} from './deploy-hooks.js';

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
	state.db = createDb(':memory:');
	runMigrations(state.db);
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

	// regression (user report): queued pushes lived in memory and a panel restart lost them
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
	});
});
