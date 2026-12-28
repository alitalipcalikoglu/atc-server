import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AgentLike } from '#lib/server/agent/client.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { listDeploys } from '#lib/server/apps/deploy-records.js';
import { startDeploy } from '#lib/server/apps/deploy-jobs.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { deploy, imageApp, jobQueue } from '#lib/server/db/schema.js';
import { dropStack, getStack, stackHooks, stackJob } from '#lib/server/docker/stacks.js';
import { follow, JobConflictError, resetJobs } from '#lib/server/platform/jobs.js';
import { DEFAULT_MAINTENANCE } from '#lib/server/platform/maintenance-settings.js';
import { setSetting } from '#lib/server/settings.js';
import {
	composeOf,
	getImageApp,
	imageIn,
	insertImageApp,
	saveSettings,
	saveSource,
	settingsSchema
} from './image-apps.js';
import {
	currentImageRelease,
	keptImages,
	noteCutImageDeploys,
	registerImages,
	runImageDeploy
} from './image-deploy.js';

const state = vi.hoisted((): { db: unknown } => ({ db: undefined }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/platform/room.js', async (importActual) => ({
	...(await importActual<object>()),
	needRoom: () => Promise.resolve()
}));
vi.mock('#lib/server/sites/container-sites.js', async (importActual) => ({
	...(await importActual<object>()),
	followContainers: () => Promise.resolve()
}));

const source = { kind: 'git', url: 'https://git.test/acme/blog.git', branch: 'main' } as const;
const file = () => `${getStack('blog').dir}/compose.yaml`;
const image = (release: string) => `localhost/atc-build/blog:${release}`;

/** A server with files, images and one container, which starts unless its image is a bad one. */
function server() {
	const files = new Map<string, string>();
	const images: string[] = [];
	const calls: { op: string; params: Record<string, unknown> }[] = [];
	const bad = {
		build: false,
		read: false,
		only: null as string | null,
		links: {} as Record<string, string>
	};
	let runs: string | null = null;
	const answers: Record<string, (p: Record<string, unknown>) => unknown> = {
		'users.list': () => ({ users: [] }),
		'fs.realpath': (p) => ({
			paths: (p.paths as string[]).map((x) => bad.links[x] ?? x)
		}),
		'fs.write': (p) => {
			files.set(p.path as string, p.content as string);
			return { ok: true };
		},
		'fs.read': (p) => {
			if (bad.read) throw new AgentError('timeout', 'no answer');
			if (String(p.path).endsWith('.pub')) return { content: 'ssh-ed25519 AAAA new\n' };
			const content = files.get(p.path as string);
			if (content === undefined) throw new AgentError('not_found', 'no such file');
			return { content };
		},
		'fs.delete': (p) => {
			for (const path of p.paths as string[]) files.delete(path);
			return { ok: true };
		},
		'job.runSteps': (p) => ({
			ok: true,
			steps: (p.steps as { name: string }[]).map((s) => ({
				name: s.name,
				code: 0,
				ms: 1,
				status: 'ok',
				tail: s.name === 'commit' ? 'deadbeef' : ''
			}))
		}),
		'docker.images': () => ({
			images: images.map((tag) => ({ id: tag, tags: [tag], size: 1, created: '', dangling: false }))
		}),
		'docker.image.build': (p) => {
			if (bad.build) throw new Error('docker build exited with 1');
			images.push(p.tag as string);
			return { ok: true, image: p.tag };
		},
		'docker.image.remove': (p) => {
			images.splice(images.indexOf(p.id as string), 1);
			return { ok: true };
		},
		'docker.compose': (p) => {
			if (p.verb === 'down') runs = null;
			if (p.verb === 'up') {
				const tag = imageIn('blog', files.get(file()) ?? '');
				if (bad.only && tag !== bad.only) throw new Error('blog exited with 1');
				runs = tag;
			}
			return { ok: true, services: [] };
		}
	};
	const agent: AgentLike = {
		call: ((op: string, params: Record<string, unknown>, o?: { onEvent?: unknown }) => {
			calls.push({ op, params });
			if (op === 'job.runSteps')
				(o?.onEvent as (e: string, d: unknown) => void)('log', {
					step: 'commit',
					stream: 'out',
					line: 'deadbeef'
				});
			return Promise.resolve().then(() => answers[op]?.(params) ?? { ok: true });
		}) as AgentLike['call']
	};
	return { agent, files, images, calls, bad, runs: () => runs };
}

let db: ReturnType<typeof testDb>;
let host: ReturnType<typeof server>;
let minute = 0;
const deployNow = (over: object = {}, deps: object = {}) =>
	runImageDeploy(
		'blog',
		{ kind: 'git', actor: 'admin', ...over },
		{
			agent: host.agent,
			db,
			now: () => new Date(Date.UTC(2026, 11, 28, 10, minute++)),
			...deps
		}
	);
const release = (dir: string | null) => dir!.split('/').at(-1)!;

beforeEach(() => {
	resetJobs();
	db = testDb();
	state.db = db;
	host = server();
	minute = 0;
	insertImageApp('blog', source, settingsSchema.parse({ port: 3000 }), db);
	registerImages();
});

describe('a deploy', () => {
	it('builds an image of its own, starts it and leaves nothing of the sources', async () => {
		const out = await deployNow();
		expect(out).toMatchObject({ status: 'ok', commit: 'deadbeef', error: null });
		const tag = image(release(out.releaseDir));
		expect(host.runs()).toBe(tag);
		expect(host.images).toEqual([tag]);
		expect(currentImageRelease('blog', db)).toBe(out.releaseDir);
		const gone = host.calls.filter((c) => c.op === 'fs.delete').flatMap((c) => c.params.paths);
		expect(gone).toContain(out.releaseDir);
		// what git keeps for itself does not get into the image
		const order = host.calls.map((c) => c.op);
		expect(gone).toContain(`${out.releaseDir}/.git`);
		expect(order.indexOf('fs.delete')).toBeLessThan(order.indexOf('docker.image.build'));
		expect(listDeploys('blog', 5, db, 'stack')[0].log).toContain('== done');
	});

	it('leaves the app as it is when the image cannot be built', async () => {
		const first = await deployNow();
		host.bad.build = true;
		const out = await deployNow();
		expect(out).toMatchObject({ status: 'failed', releaseDir: null });
		expect(out.error).toContain('docker build exited with 1');
		expect(host.runs()).toBe(image(release(first.releaseDir)));
		expect(
			host.calls.filter((c) => c.op === 'docker.compose' && c.params.verb === 'up')
		).toHaveLength(1);
	});

	it('goes back to the image of before when the new one does not stay up', async () => {
		const first = await deployNow();
		host.bad.only = image(release(first.releaseDir));
		const out = await deployNow();
		expect(out.status).toBe('rolled_back');
		expect(host.runs()).toBe(image(release(first.releaseDir)));
		expect(host.images).toEqual([image(release(first.releaseDir))]);
		expect(currentImageRelease('blog', db)).toBe(first.releaseDir);
	});

	it('changes nothing when the file of the running one cannot be read', async () => {
		const first = await deployNow();
		host.bad.read = true;
		expect((await deployNow()).status).toBe('failed');
		expect(host.runs()).toBe(image(release(first.releaseDir)));
		expect(host.files.has(file())).toBe(true);
	});

	it('takes the first one down when it does not work: nothing is left restarting', async () => {
		saveSettings('blog', settingsSchema.parse({ port: 3000, healthPath: '/up' }), db);
		const out = await deployNow({}, { healthMs: 250, fetch: () => Promise.reject(new Error('x')) });
		expect(out).toMatchObject({ status: 'failed', releaseDir: null });
		expect(host.runs()).toBeNull();
		expect(host.files.has(file())).toBe(false);
	});

	it('does not build a folder that a link of the repository leads out of', async () => {
		saveSettings('blog', settingsSchema.parse({ port: 3000, folder: 'web' }), db);
		const dir = '/srv/image-builds/blog/releases';
		for (let i = 0; i < 9; i++) host.bad.links[`${dir}/20261228-10000${i}/web`] = '/etc';
		for (let i = 0; i < 9; i++) host.bad.links[`${dir}/20261228-100${i}00/web`] = '/etc';
		const out = await deployNow();
		expect(out.status).toBe('failed');
		expect(host.calls.some((c) => c.op === 'docker.image.build')).toBe(false);
	});

	it('keeps as many images as the panel is told to, and the one that runs', async () => {
		setSetting('maintenance', { ...DEFAULT_MAINTENANCE, appReleases: 2 }, db);
		for (let i = 0; i < 4; i++) await deployNow();
		expect(host.images).toHaveLength(2);
		expect(host.images).toContain(host.runs());
	});
});

describe('going back', () => {
	it('starts the image of an earlier release without building', async () => {
		const first = await deployNow();
		await deployNow();
		const builds = () => host.calls.filter((c) => c.op === 'docker.image.build').length;
		const before = builds();
		const out = await deployNow({ kind: 'rollback', releaseDir: first.releaseDir });
		expect(out).toMatchObject({ status: 'ok', releaseDir: first.releaseDir });
		expect(builds()).toBe(before);
		expect(host.runs()).toBe(image(release(first.releaseDir)));
	});

	it('says so when the image is gone, and changes nothing', async () => {
		const first = await deployNow();
		const second = await deployNow();
		host.images.splice(0, 1);
		const out = await deployNow({ kind: 'rollback', releaseDir: first.releaseDir });
		expect(out.status).toBe('failed');
		expect(host.runs()).toBe(image(release(second.releaseDir)));
	});
});

describe('beside the stack', () => {
	it('neither is deployed while its containers are changed by hand, nor the other way round', async () => {
		const stop = Promise.withResolvers<never>();
		const held: AgentLike = { call: () => stop.promise };
		const byHand = stackJob(getStack('blog'), 'restart', undefined, held);
		expect(() => startDeploy('stack', 'blog', { kind: 'git', actor: 'a' })).toThrow(
			JobConflictError
		);
		stop.reject(new Error('stop'));
		await expect(follow(byHand, () => undefined)).rejects.toThrow();
		const deploying = startDeploy('stack', 'blog', { kind: 'git', actor: 'a' });
		expect(() => stackJob(getStack('blog'), 'restart')).toThrow(JobConflictError);
		await follow(deploying, () => undefined).catch(() => undefined);
	});

	it('makes a missing image again before a start: a backup restored elsewhere has none', async () => {
		const out = await deployNow();
		const tag = image(release(out.releaseDir));
		host.images.length = 0;
		const said: string[] = [];
		const up = () =>
			stackHooks.beforeUp(
				getStack('blog'),
				(l) => said.push(l),
				host.agent,
				new AbortController().signal
			);
		await up();
		expect(host.images).toEqual([tag]);
		expect(said[0]).toContain('made again');
		// it is there now
		await up();
		expect(host.images).toEqual([tag]);
	});

	it('is ready for a restore on a server that never saw it, or says which key it needs', async () => {
		const key = 'ssh-ed25519 AAAA old';
		saveSource('blog', { ...source, url: 'git@git.test:acme/blog.git', publicKey: key }, db);
		const compose = composeOf(
			'blog',
			settingsSchema.parse({ port: 3000 }),
			image('20261201-080000')
		);
		const restore = () =>
			stackHooks.beforeRestore(getImageApp('blog', db)!, compose, () => undefined, host.agent);
		host.bad.build = true;
		await expect(restore()).rejects.toThrow(/ssh-ed25519 AAAA new/);
		host.bad.build = false;
		await restore();
		expect(host.images).toEqual([image('20261201-080000')]);
	});

	it('takes everything of the app with it when the stack is removed', async () => {
		await deployNow();
		await stackHooks.removed('blog', () => undefined, host.agent);
		expect(await keptImages('blog', host.agent)).toEqual([]);
		expect(getImageApp('blog', db)).toBeUndefined();
		expect(db.select().from(deploy).all()).toEqual([]);
		const gone = host.calls.filter((c) => c.op === 'fs.delete').flatMap((c) => c.params.paths);
		expect(gone).toEqual(expect.arrayContaining(['/srv/atc-git/image.blog']));
		await dropStack(getStack('blog'));
		expect(db.select().from(imageApp).all()).toEqual([]);
	});
});

describe('a deploy the panel left half way', () => {
	const cut = (switchedAt: string | null) =>
		db
			.insert(deploy)
			.values({
				targetKind: 'stack',
				targetId: 'blog',
				kind: 'git',
				status: 'running',
				actor: 'a',
				startedAt: '2026-12-28T11:00:00.000Z',
				switchedAt
			})
			.run();
	const waiting = () =>
		db.select().from(jobQueue).where(eq(jobQueue.key, 'image-recover:blog')).all();

	it('is noted only when it had begun to replace the container of a good one', async () => {
		cut('2026-12-28T11:01:00.000Z');
		// never deployed before: there is nothing to go back to
		expect(noteCutImageDeploys(db)).toBe(0);
		db.delete(deploy).run();
		await deployNow();
		cut(null);
		expect(noteCutImageDeploys(db)).toBe(0);
		cut('2026-12-28T11:01:00.000Z');
		expect(noteCutImageDeploys(db)).toBe(1);
		expect(waiting()).toHaveLength(1);
	});
});
