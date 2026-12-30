import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AgentLike } from '#lib/server/agent/client.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { listDeploys } from '#lib/server/apps/deploy-records.js';
import { startDeploy } from '#lib/server/apps/deploy-jobs.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { deploy, imageApp, jobQueue, notificationEvent } from '#lib/server/db/schema.js';
import { listContainers } from '#lib/server/docker/docker.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import { dropStack, getStack, stackHooks, stackJob } from '#lib/server/docker/stacks.js';
import { stackWatch } from '#lib/server/docker/stack-watch.js';
import { follow, type Job, JobConflictError, resetJobs } from '#lib/server/platform/jobs.js';
import { DEFAULT_MAINTENANCE } from '#lib/server/platform/maintenance-settings.js';
import { setSetting } from '#lib/server/settings.js';
import {
	composeOf,
	getImageApp,
	imageIn,
	insertImageApp,
	notesIn,
	saveSettings,
	saveSource,
	settingsSchema
} from './image-apps.js';
import { afterJob, noteCutImageDeploys, recoverImage } from './image-back.js';
import { bringImage } from './image-build.js';
import { registerImages, runImageDeploy } from './image-deploy.js';
import { currentImageRelease, keptImages, sealFiles } from './image-releases.js';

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

vi.mock('#lib/server/docker/docker.js', async (importActual) => ({
	...(await importActual<object>()),
	listContainers: vi.fn(() => Promise.resolve([]))
}));
const running = {
	name: 'blog-blog-1',
	state: 'running',
	labels: {
		'com.docker.compose.project': 'blog',
		'com.docker.compose.service': 'blog'
	},
	addresses: ['172.20.0.2'],
	ports: []
} as unknown as DockerContainer;

const source = { kind: 'git', url: 'https://git.test/acme/blog.git', branch: 'main' } as const;
const COMMIT = 'c0ffee'.padEnd(40, '0');
const BASES = { 'docker.io/library/node:22': `sha256:${'a'.repeat(64)}` };
const file = () => `${getStack('blog').dir}/compose.yaml`;
const composeFile = file;
const image = (release: string) => `localhost/atc-build/blog:${release}`;

/** A server with files, images and one container, which starts unless its image is a bad one. */
function server() {
	const files = new Map<string, string>();
	const images: string[] = [];
	const calls: { op: string; params: Record<string, unknown> }[] = [];
	const bad = {
		build: false,
		bases: false,
		read: false,
		gone: false,
		/** The newest commit; the one of the backup by itself. */
		clones: null as string | null,
		only: null as string | null,
		links: {} as Record<string, string>,
		/** What the folder of the repository holds, as look-inside.ts prints it. */
		inside: ['F Dockerfile']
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
			for (const path of p.paths as string[])
				if (!files.delete(path) && path.endsWith('compose.yaml'))
					throw new AgentError('not_found', `${path}: no such file`);
			return { ok: true };
		},
		'job.runSteps': (p) => ({
			ok: true,
			steps: (p.steps as { name: string }[]).map((s) => ({
				name: s.name,
				code: 0,
				ms: 1,
				status: 'ok',
				tail: s.name === 'commit' ? COMMIT : ''
			}))
		}),
		'docker.images': () => ({
			images: images.map((tag) => ({ id: tag, tags: [tag], size: 1, created: '', dangling: false }))
		}),
		'docker.image.build': (p) => {
			if (bad.build || (bad.bases && p.bases)) throw new Error('docker build exited with 1');
			images.push(p.tag as string);
			return { ok: true, image: p.tag, bases: BASES };
		},
		'docker.image.remove': (p) => {
			if (!images.includes(p.id as string)) throw new AgentError('not_found', 'no such image');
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
			return {
				ok: true,
				services: [
					{
						service: 'web',
						name: 'web-1',
						state: 'running',
						exitCode: 0,
						health: null,
						restarts: 0
					}
				]
			};
		}
	};
	const agent: AgentLike = {
		call: ((op: string, params: Record<string, unknown>, o?: { onEvent?: unknown }) => {
			calls.push({ op, params });
			if (op === 'job.runSteps')
				for (const { name } of params.steps as { name: string }[]) {
					if (name === 'look')
						for (const line of bad.inside)
							(o?.onEvent as (e: string, d: unknown) => void)('log', { stream: 'out', line });
					const line =
						name === 'commit'
							? (bad.clones ?? COMMIT)
							: name === 'inspect' && bad.gone
								? 'gone'
								: null;
					if (line)
						(o?.onEvent as (e: string, d: unknown) => void)('log', {
							step: name,
							stream: 'out',
							line
						});
				}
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
	Object.assign(stackWatch, { ms: 0, everyMs: 1 });
	resetJobs();
	db = testDb();
	state.db = db;
	host = server();
	minute = 0;
	insertImageApp('blog', source, settingsSchema.parse({ port: 3000 }), db);
	registerImages();
});

describe('a repository without a Dockerfile', () => {
	const b64 = (text: string) => Buffer.from(text).toString('base64');
	const file = (name: string, text: string) => [`F ${name}`, `C ${b64(name)} ${b64(text)}`];
	const written = () => host.calls.find((c) => c.op === 'fs.write' && c.params.createOnly);

	it('is built with one the panel wrote, and made again with the very same', async () => {
		host.bad.inside = [...file('requirements.txt', 'flask'), ...file('app.py', 'x = Flask()')];
		const out = await deployNow();
		expect(out, out.error ?? '').toMatchObject({ status: 'ok' });
		expect(written()!.params.path).toBe(`${out.releaseDir}/Dockerfile`);
		const text = written()!.params.content;
		expect(text).toContain('app:x');
		expect(notesIn(host.files.get(composeFile())!)!.written).toBe(text);
		expect(listDeploys('blog', 5, db, 'stack')[0].log).toContain('Flask, app:x');
		// from a backup, without its image: nothing is looked at, a newer panel might write another
		host.images.length = 0;
		host.calls.length = 0;
		host.bad.inside = [];
		const row = getImageApp('blog', db)!;
		const compose = host.files.get(composeFile())!;
		await bringImage(row, compose, { agent: host.agent, emit: () => undefined });
		expect(written()!.params.content).toBe(text);
		expect(host.images).toHaveLength(1);
	});
	it('is refused with a reason when it is of another kind', async () => {
		host.bad.inside = ['F package.json'];
		const out = await deployNow();
		expect(out).toMatchObject({ status: 'failed', error: m.images_error_no_dockerfile() });
		expect(host.images).toEqual([]);
	});
});

describe('a deploy', () => {
	it('builds an image of its own, starts it and leaves nothing of the sources', async () => {
		const out = await deployNow();
		expect(out).toMatchObject({ status: 'ok', commit: COMMIT, error: null });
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
		// regression: each failed try before the first success left its image on the disk
		expect(host.images).toEqual([]);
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

	// regression: the old image was started with the variables, folders and memory of today
	it('starts it with the settings it ran with; the saved ones wait for the next deploy', async () => {
		const set = (WORD: string, port: number) =>
			saveSettings('blog', settingsSchema.parse({ port, env: { WORD } }), db);
		set('old', 3000);
		const first = await deployNow();
		const compose = () => host.files.get(file()) ?? '';
		const was = compose();
		set('new', 4000);
		await deployNow();
		expect(compose()).toContain('"WORD": "new"');
		await deployNow({ kind: 'rollback', releaseDir: first.releaseDir });
		expect(compose()).toBe(was);
		await deployNow();
		expect(compose()).toContain('"WORD": "new"');
		// the values may be passwords: none of them is readable in the records
		expect(JSON.stringify(db.select().from(deploy).all())).not.toContain('WORD');
	});

	// regression: a container that was started counted as an app that works again
	it('is no success when the one of before does not answer any more', async () => {
		saveSettings('blog', settingsSchema.parse({ port: 3000, healthPath: '/up' }), db);
		vi.mocked(listContainers).mockResolvedValue([running]);
		const ok = { healthMs: 250, fetch: () => Promise.resolve(new Response('')) };
		expect((await deployNow({}, ok)).status).toBe('ok');
		const down = { healthMs: 250, fetch: () => Promise.reject(new Error('x')) };
		const out = await deployNow({}, down);
		expect(out.status).toBe('failed');
		expect(out.error).toContain(m.images_error_back({ error: '', why: '' }).trim().slice(0, 20));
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
			image('20261201-080000'),
			{ commit: COMMIT, bases: BASES }
		);
		const restore = () =>
			stackHooks.beforeRestore(getImageApp('blog', db)!, compose, () => undefined, host.agent, {
				newer: false,
				content: null
			});
		host.bad.build = true;
		await expect(restore()).rejects.toThrow(/ssh-ed25519 AAAA new/);
		host.bad.build = false;
		await restore();
		expect(host.images).toEqual([image('20261201-080000')]);
	});

	// regression: the newest commit was built for the data of an old backup, and nobody was asked
	it('builds the commit of the backup, and another one only when that was allowed', async () => {
		const settings = settingsSchema.parse({ port: 3000 });
		const tag = image('20261201-080000');
		const restore = (commit: string | null, newer: boolean) => {
			host.calls.length = 0;
			const compose = composeOf('blog', settings, tag, { commit, bases: BASES });
			const row = getImageApp('blog', db)!;
			return stackHooks.beforeRestore(row, compose, () => undefined, host.agent, {
				newer,
				content: null
			});
		};
		const steps = () =>
			host.calls
				.filter((c) => c.op === 'job.runSteps')
				.flatMap((c) => c.params.steps as { name: string; args: string[] }[]);
		await restore(COMMIT, false);
		expect(steps().find((s) => s.name === 'inspect')?.args).toContain(COMMIT);
		expect(steps().some((s) => s.name === 'clone')).toBe(false);
		expect(host.images).toEqual([tag]);

		host.images.length = 0;
		host.bad.gone = true;
		await expect(restore(COMMIT, false)).rejects.toThrow(COMMIT);
		await expect(restore(null, false)).rejects.toThrow(
			m.images_error_commit_unknown({ name: 'blog' })
		);
		expect(host.images).toEqual([]);
		// regression: it was given the name of the old one, and the file went on naming the old commit
		host.bad.clones = 'beef'.padEnd(40, '0');
		const other = (await restore(COMMIT, true))!;
		expect(steps().some((s) => s.name === 'clone')).toBe(true);
		expect(host.images).toHaveLength(1);
		expect(host.images[0]).not.toBe(tag);
		expect(host.images[0] > tag).toBe(true);
		expect(imageIn('blog', other)).toBe(host.images[0]);
		expect(notesIn(other)).toMatchObject({ commit: host.bad.clones, port: 3000 });
	});

	it('says in the compose file what its image was made from', async () => {
		await deployNow();
		expect(notesIn(host.files.get(file()) ?? '')).toMatchObject({
			commit: COMMIT,
			dockerfile: 'Dockerfile',
			folder: '',
			bases: BASES
		});
	});

	// regression: made again with the Dockerfile set by now, on the base images of now
	it('makes a missing image from what it was made from, not from the settings of now', async () => {
		await deployNow();
		saveSettings('blog', settingsSchema.parse({ port: 3000, dockerfile: 'docker/New' }), db);
		const start = async () => {
			host.images.length = 0;
			host.calls.length = 0;
			await stackHooks.beforeUp(
				getStack('blog'),
				() => undefined,
				host.agent,
				new AbortController().signal
			);
			return host.calls.filter((c) => c.op === 'docker.image.build').map((c) => c.params);
		};
		expect(await start()).toMatchObject([{ dockerfile: 'Dockerfile', bases: BASES }]);
		// regression: with a base image no registry has any more, today's was taken without a word and
		// the image got the name of the old one
		const before = host.files.get(file());
		host.bad.bases = true;
		await expect(start()).rejects.toThrow('docker build exited with 1');
		expect(host.images).toEqual([]);
		expect(host.files.get(file())).toBe(before);
	});

	it('gives an image on other base images a name of its own, and only when that was allowed', async () => {
		const tag = image('20261201-080000');
		const compose = composeOf('blog', settingsSchema.parse({ port: 3000 }), tag, {
			commit: COMMIT,
			dockerfile: 'Dockerfile',
			folder: '',
			bases: { 'docker.io/library/node:20': `sha256:${'b'.repeat(64)}` }
		});
		const restore = (newer: boolean) =>
			stackHooks.beforeRestore(getImageApp('blog', db)!, compose, () => undefined, host.agent, {
				newer,
				content: null
			});
		host.bad.bases = true;
		await expect(restore(false)).rejects.toThrow('docker build exited with 1');
		const other = (await restore(true))!;
		expect(host.images).toEqual([imageIn('blog', other)]);
		expect(host.images[0]).not.toBe(tag);
		expect(notesIn(other)).toMatchObject({ commit: COMMIT, bases: BASES });
		expect(db.select().from(notificationEvent).all()).toHaveLength(1);
	});

	it('names an image anew when nobody wrote down its base images', async () => {
		await deployNow();
		const notes = { ...notesIn(host.files.get(file())!)!, bases: undefined };
		const old = host.images[0];
		host.files.set(file(), composeOf('blog', settingsSchema.parse({ port: 3000 }), old, notes));
		host.images.length = 0;
		await stackHooks.beforeUp(
			getStack('blog'),
			() => undefined,
			host.agent,
			new AbortController().signal
		);
		expect(host.images).toHaveLength(1);
		expect(host.images[0]).not.toBe(old);
		expect(imageIn('blog', host.files.get(file())!)).toBe(host.images[0]);
		expect(notesIn(host.files.get(file())!)).toMatchObject({ commit: COMMIT, bases: BASES });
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
	const DIR = '/srv/image-builds/blog/releases/20261228-110000';
	const cut = (over: Partial<typeof deploy.$inferInsert> = {}) =>
		db
			.insert(deploy)
			.values({
				targetKind: 'stack',
				targetId: 'blog',
				kind: 'git',
				status: 'running',
				actor: 'a',
				startedAt: '2026-12-28T11:00:00.000Z',
				releaseDir: DIR,
				...over
			})
			.returning()
			.get();
	const switched = (previous: string | null) => ({
		switchedAt: '2026-12-28T11:01:00.000Z',
		startedWith: sealFiles({ compose: 'half', previous })
	});
	const status = (id: number) => db.select().from(deploy).where(eq(deploy.id, id)).get()!.status;
	const recover = (d: ReturnType<typeof cut>) =>
		recoverImage(d, () => undefined, { agent: host.agent, db });
	const events = () =>
		db.select().from(notificationEvent).where(eq(notificationEvent.kind, 'deploy.recovery')).all();

	it('is noted whatever it had come to, a first one too', () => {
		cut();
		expect(noteCutImageDeploys(db)).toBe(1);
		expect(
			db.select().from(jobQueue).where(eq(jobQueue.key, 'image-recover:blog')).all()
		).toHaveLength(1);
	});

	// regression: a first deploy that was cut left its container restarting for good
	it('leaves nothing of a first one', async () => {
		host.files.set(file(), 'half');
		host.images.push(image('20261228-110000'));
		await recover(cut(switched(null)));
		expect(host.files.has(file())).toBe(false);
		expect(host.images).toEqual([]);
		expect(host.calls.some((c) => c.op === 'docker.compose' && c.params.verb === 'down')).toBe(
			true
		);
		expect(host.calls.filter((c) => c.op === 'fs.delete').flatMap((c) => c.params.paths)).toContain(
			DIR
		);
		expect(events()).toHaveLength(1);
	});

	// regression: cut before its file was written it failed every time, on the file that was not there
	it('is right with a first one that had written nothing yet, as often as it is asked', async () => {
		const d = cut(switched(null));
		await recover(d);
		await recover(d);
		expect(host.files.has(file())).toBe(false);
		expect(host.runs()).toBeNull();
	});

	it('leaves alone what was put there since', async () => {
		await deployNow();
		const restored = host.files.get(file())!;
		await recover(cut(switched('older')));
		expect(host.files.get(file())).toBe(restored);
		expect(host.images).toContain(imageIn('blog', restored));
	});

	// regression: one failure of Docker or of the agent and it was forgotten, half replaced as it was
	it('is tried again after a job of it that failed, until it works or somebody steps in', () => {
		const key = 'image-recover:blog';
		const row = () => db.select().from(jobQueue).where(eq(jobQueue.key, key)).get();
		const ends = (kind: string, status: Job['status']) =>
			afterJob({ kind, status, error: status === 'failed' ? 'no answer' : null });
		const running = () => db.update(jobQueue).set({ status: 'running' }).run();
		cut(switched('older'));
		noteCutImageDeploys(db);
		running();
		ends('docker.stack:blog', 'failed');
		expect(row()).toMatchObject({ status: 'waiting', attempts: 1, lastError: 'no answer' });
		expect(row()!.nextAt).not.toBeNull();
		// a failed attempt by hand changes nothing
		ends('docker.stack:blog', 'failed');
		ends('docker.stack:other', 'ok');
		expect(row()).toMatchObject({ attempts: 1 });
		running();
		ends('docker.stack:blog', 'ok');
		expect(row()).toBeUndefined();
		noteCutImageDeploys(db);
		running();
		ends('docker.stack:blog', 'failed');
		ends('docker.stack:blog', 'ok');
		expect(row()).toBeUndefined();
	});

	// regression: a deploy that failed and could not go back dropped the file of before; nothing tried again
	it('goes on trying when a deploy fails and the one of before does not start either', async () => {
		await deployNow();
		const good = host.files.get(file())!;
		host.bad.only = 'none';
		const out = await deployNow();
		expect(out.status).toBe('failed');
		const key = 'image-recover:blog';
		const row = () => db.select().from(jobQueue).where(eq(jobQueue.key, key)).get();
		expect(row()).toMatchObject({ status: 'waiting', attempts: 1 });
		expect(events()).toMatchObject([{ severity: 'critical', state: 'firing' }]);
		// the end of the deploy itself does not end it
		afterJob({ kind: 'deploy:stack:blog', status: 'failed', error: 'x' });
		expect(row()).toMatchObject({ status: 'waiting', attempts: 1 });
		host.bad.only = null;
		const d = db.select().from(deploy).where(eq(deploy.id, out.id)).get()!;
		await recoverImage(d, () => undefined, { agent: host.agent, db, ended: true });
		expect(host.files.get(file())).toBe(good);
		expect(host.runs()).toBe(imageIn('blog', good));
		expect(status(out.id)).toBe('rolled_back');
		expect(events()).toMatchObject([{ state: 'resolved' }]);
	});

	it('forgets the wait once a later deploy works', async () => {
		await deployNow();
		host.bad.only = 'none';
		await deployNow();
		expect(db.select().from(jobQueue).all()).toHaveLength(1);
		host.bad.only = null;
		expect((await deployNow()).status).toBe('ok');
		expect(db.select().from(jobQueue).all()).toEqual([]);
	});

	it('puts back the very file it had replaced', async () => {
		await deployNow();
		const good = host.files.get(file())!;
		host.files.set(file(), 'half');
		const d = cut(switched(good));
		await recover(d);
		expect(host.files.get(file())).toBe(good);
		expect(host.runs()).toBe(imageIn('blog', good));
		expect(status(d.id)).toBe('rolled_back');
	});

	it('does not touch a container the deploy had not come to', async () => {
		await deployNow();
		const ups = () => host.calls.filter((c) => c.op === 'docker.compose').length;
		const before = ups();
		await recover(cut());
		expect(ups()).toBe(before);
	});

	it('says so when the one of before does not start again', async () => {
		await deployNow();
		const good = host.files.get(file())!;
		host.bad.only = 'none';
		await expect(recover(cut(switched(good)))).rejects.toThrow('exited with 1');
		expect(events()[0].severity).toBe('critical');
	});
});
