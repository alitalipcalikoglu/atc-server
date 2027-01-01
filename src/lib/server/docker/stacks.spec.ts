import { keptCopies, stackPlan } from '#lib/server/docker/stack-plan.js';
import { describe, expect, it, vi } from 'vitest';
import { stack } from '#lib/server/db/schema.js';
import {
	cancelJob,
	follow,
	resetJobs,
	startAnyJob as startJob
} from '#lib/server/platform/jobs.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import {
	composeServices,
	createStack,
	deleteStack,
	groupByProject,
	stackJob,
	updateStack
} from './stacks.js';
import { serviceFailure, stackWatch } from './stack-watch.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import { testDb } from '#lib/server/db/db-testing.js';
import * as m from '#lib/paraglide/messages.js';

const db = testDb();
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => db
}));
const room = vi.hoisted(() => ({ asked: [] as string[][] }));
vi.mock('#lib/server/platform/room.js', async (importActual) => ({
	...(await importActual<object>()),
	needRoom: (...paths: string[]) => {
		room.asked.push(paths);
		return Promise.resolve();
	}
}));
vi.mock('#lib/server/sites/container-sites.js', async (importActual) => ({
	...(await importActual<object>()),
	followContainers: () => Promise.resolve()
}));

describe('composeServices', () => {
	it('lists the top-level service names and ignores nested keys and other sections', () => {
		const yaml = [
			'services:',
			'  web:',
			'    image: nginx',
			'    ports:',
			'      - "8080:80"',
			'  db:',
			'    image: postgres',
			'volumes:',
			'  data:',
			''
		].join('\n');
		expect(composeServices(yaml)).toEqual(['web', 'db']);
		expect(composeServices('version: "3"\n')).toEqual([]);
		// regression: files Compose accepts were refused with "no services"
		for (const text of [
			'services:\n    web:\n        image: a',
			'services: # all\n  web: # the site\n    image: a',
			'services:\n  "web":\n    image: a',
			'{"services":{"web":{"image":"a"}}}',
			'services: { web: { image: a } }',
			'x-app: &app\n  image: a\nservices:\n  web:\n    <<: *app'
		])
			expect(composeServices(text)).toEqual(['web']);
		expect(composeServices('services: [')).toEqual([]);
	});
});

describe('groupByProject', () => {
	it('groups containers by their compose project and skips loose ones', () => {
		const c = (name: string, composeProject: string | null): DockerContainer => ({
			id: name,
			name,
			image: 'x',
			state: 'running',
			status: 'Up',
			created: '',
			labels: {},
			ports: [],
			managed: false,
			composeProject,
			addresses: [],
			hostNetwork: false,
			imageUpdate: false
		});
		const g = groupByProject([c('a-web-1', 'a'), c('a-db-1', 'a'), c('loose', null)]);
		expect([...g.keys()]).toEqual(['a']);
		expect(g.get('a')?.map((x) => x.name)).toEqual(['a-web-1', 'a-db-1']);
	});
});

describe('deleteStack', () => {
	const row = { name: 'blog', dir: '/srv/stacks/blog', createdAt: '', updatedAt: '' };
	const run = async (forget: boolean) => {
		resetJobs();
		db.delete(stack).run();
		db.insert(stack).values(row).run();
		const ops: string[] = [];
		const via: AgentLike = {
			call: ((op: string) => {
				ops.push(op);
				return op === 'docker.compose'
					? Promise.reject(new Error('cannot connect to Docker'))
					: Promise.resolve({ ok: true, entries: [] });
			}) as never
		};
		const removed = vi.fn();
		const job = deleteStack(row, false, { forget, via, removed });
		const error = await follow(job, () => undefined).then(
			() => null,
			(e: Error) => e.message
		);
		return { error, ops, removed, left: db.select().from(stack).all().length };
	};
	// regression: `./data:/var/lib/mysql` went with the folder though the data was not chosen
	it('keeps what the containers wrote into its folder, unless the data is to go', async () => {
		const files = ['compose.yaml', '.env', '.env.previous', '.compose-new-0a1b.yaml'];
		const gone = async (removeData: boolean, names: string[]) => {
			resetJobs();
			db.delete(stack).run();
			db.insert(stack).values(row).run();
			const paths: string[] = [];
			const via: AgentLike = {
				call: ((op: string, p: { paths: string[] }) => {
					if (op === 'fs.delete') paths.push(...p.paths);
					return Promise.resolve(
						op === 'fs.list' ? { entries: names.map((name) => ({ name })) } : { ok: true }
					);
				}) as never
			};
			await follow(deleteStack(row, removeData, { via, ours: ['config'] }), () => undefined);
			expect(db.select().from(stack).all()).toEqual([]);
			return paths;
		};
		expect(await gone(false, [...files, 'config', 'data'])).toEqual(
			[...files, 'config'].map((f) => `${row.dir}/${f}`)
		);
		expect(await gone(false, ['data'])).toEqual([]);
		expect(await gone(false, files)).toEqual([row.dir]);
		expect(await gone(true, [...files, 'data'])).toEqual([row.dir]);
	});
	it('keeps a stack that could not be stopped, unless told to give it up', async () => {
		// regression: its files and record went while its containers ran on with nothing to manage them
		const kept = await run(false);
		expect(kept.error).toContain('cannot connect to Docker');
		expect(kept.ops).not.toContain('fs.delete');
		expect(kept.removed).not.toHaveBeenCalled();
		expect(kept.left).toBe(1);
		const gone = await run(true);
		expect(gone.error).toBeNull();
		expect(gone.ops).toContain('fs.delete');
		expect(gone.left).toBe(0);
	});
});

describe('a stack file the agent refuses', () => {
	const YAML = 'services:\n  web:\n    image: nginx\n';
	type Call = { op: string; params: Record<string, unknown> };
	/** `there`: the folder is there before the call. `needs`: the variable the file asks for. */
	const host = (o: { there?: boolean; refuse?: boolean; needs?: string } = {}) => {
		const calls: Call[] = [];
		const files = new Map<string, string>();
		const via: AgentLike = {
			call: ((op: string, params: Record<string, unknown>) => {
				calls.push({ op, params });
				if (op === 'fs.stat')
					return o.there
						? Promise.resolve({})
						: Promise.reject(Object.assign(new Error('not found'), { code: 'not_found' }));
				if (op === 'fs.write') files.set(String(params.path), String(params.content));
				if (op === 'fs.delete') for (const p of params.paths as string[]) files.delete(p);
				if (op === 'docker.compose') {
					const envFile = typeof params.envFile === 'string' ? params.envFile : '.env';
					const env = files.get(`${String(params.dir)}/${envFile}`) ?? '';
					if (o.refuse || (o.needs && !env.includes(`${o.needs}=`)))
						return Promise.reject(
							Object.assign(new Error('compose config: required variable is missing'), {
								code: 'bad_request'
							})
						);
				}
				return Promise.resolve({ ok: true, output: '{}' });
			}) as never
		};
		return { via, calls, files, deleted: () => calls.filter((c) => c.op === 'fs.delete') };
	};

	it('leaves no folder behind, with or without an .env; a folder of before stays', async () => {
		db.delete(stack).run();
		for (const env of [undefined, 'A=1\n']) {
			const h = host({ refuse: true });
			await expect(createStack('shop', YAML, env, h.via)).rejects.toThrow('required variable');
			expect(h.deleted().map((c) => c.params)).toEqual([
				{ paths: [expect.stringMatching(/\/shop$/)], recursive: true }
			]);
		}
		const mine = host({ refuse: true, there: true });
		await expect(createStack('shop', YAML, undefined, mine.via)).rejects.toThrow();
		// the folder stays; the file this call put into it does not
		expect(mine.deleted().map((c) => c.params)).toEqual([
			{ paths: [expect.stringMatching(/\/shop\/compose\.yaml$/)], recursive: false }
		]);
		expect(db.select().from(stack).all()).toEqual([]);
		// one that is accepted keeps its folder and gets its record
		const ok = host();
		const row = await createStack('shop', YAML, undefined, ok.via);
		expect(ok.deleted()).toEqual([]);
		expect(db.select().from(stack).all()).toHaveLength(1);
		expect(row.dir).toMatch(/\/shop$/);
	});

	it('is judged with the values it is about to get, not with those in use', async () => {
		const row = { name: 'shop', dir: '/srv/stacks/shop', createdAt: '', updatedAt: '' };
		// the new file needs a variable only the new values have
		const h = host({ needs: 'TOKEN' });
		h.files.set('/srv/stacks/shop/.env', 'OLD=1\n');
		await updateStack(row, YAML, 'TOKEN=abc\n', h.via);
		const judged = h.calls.find((c) => c.op === 'docker.compose')!.params;
		expect(judged.file).toMatch(/^\.compose-new-[0-9a-f]{12}\.yaml$/);
		expect(judged.envFile).toMatch(/^\.env-new-[0-9a-f]{12}$/);
		// both are in place afterwards and nothing of the trial is left
		expect([...h.files.keys()].sort()).toEqual([
			'/srv/stacks/shop/.env',
			'/srv/stacks/shop/compose.yaml'
		]);
		expect(h.files.get('/srv/stacks/shop/.env')).toBe('TOKEN=abc\n');

		// a file that only passes with the values in use does not replace the running one
		const old = host({ needs: 'OLD' });
		old.files.set('/srv/stacks/shop/.env', 'OLD=1\n');
		old.files.set('/srv/stacks/shop/compose.yaml', 'before');
		await expect(updateStack(row, YAML, 'TOKEN=abc\n', old.via)).rejects.toThrow(
			'required variable'
		);
		expect(Object.fromEntries(old.files)).toEqual({
			'/srv/stacks/shop/.env': 'OLD=1\n',
			'/srv/stacks/shop/compose.yaml': 'before'
		});
		// an edit of the file alone is judged with the values in use, as before
		const plain = host({ needs: 'OLD' });
		plain.files.set('/srv/stacks/shop/.env', 'OLD=1\n');
		await updateStack(row, YAML, undefined, plain.via);
		expect(plain.calls.find((c) => c.op === 'docker.compose')!.params).not.toHaveProperty(
			'envFile'
		);
	});
});

// regression: the room was looked for in /var/lib/docker whatever Docker's data folder was
describe('the room a stack needs', () => {
	const row = { name: 'shop', dir: '/srv/stacks/shop', createdAt: '', updatedAt: '' };
	const run = async (verb: 'up' | 'update' | 'down' | 'restart', status: () => Promise<object>) => {
		resetJobs();
		room.asked = [];
		const via: AgentLike = {
			call: ((op: string) =>
				op === 'docker.status' ? status() : Promise.resolve({ ok: true, output: '' })) as never
		};
		await follow(stackJob(row, verb, { via }), () => undefined);
		return room.asked;
	};
	it('is looked for on the disk Docker keeps its data on', async () => {
		const moved = () => Promise.resolve({ dataRoot: '/mnt/big/docker' });
		expect(await run('up', moved)).toEqual([['/mnt/big/docker', '/var/lib/containerd']]);
		expect(await run('update', moved)).toEqual([['/mnt/big/docker', '/var/lib/containerd']]);
		// what brings no image asks for none
		expect(await run('down', moved)).toEqual([]);
		expect(await run('restart', moved)).toEqual([]);
	});
	it('falls back to the usual folder while Docker does not say', async () => {
		const usual = [['/var/lib/docker', '/var/lib/containerd']];
		expect(await run('up', () => Promise.resolve({}))).toEqual(usual);
		expect(await run('up', () => Promise.reject(new Error('agent is away')))).toEqual(usual);
	});
});

// regression: a start that had to bring images could not be given up, and was cut half way
describe('the steps of a stack that is started', () => {
	const row = { name: 'shop', dir: '/srv/stacks/shop', createdAt: '', updatedAt: '' };
	type Call = { verb: string; missing?: boolean; idleMs?: number; timeoutMs?: number };
	const host = (on: Partial<Record<string, (signal?: AbortSignal) => Promise<object>>> = {}) => {
		const calls: Call[] = [];
		const via: AgentLike = {
			call: ((
				op: string,
				params: { verb: string; missing?: boolean },
				opts: { idleMs?: number; timeoutMs?: number; signal?: AbortSignal } = {}
			) => {
				if (op !== 'docker.compose') return Promise.resolve({});
				calls.push({
					verb: params.verb,
					...(params.missing === undefined ? {} : { missing: params.missing }),
					...(opts.idleMs === undefined ? {} : { idleMs: opts.idleMs })
				});
				return on[params.verb]?.(opts.signal) ?? Promise.resolve({ ok: true, output: '' });
			}) as never
		};
		return { via, calls };
	};

	it('brings and builds the images first, each as a step of its own, then starts and looks', async () => {
		resetJobs();
		const up = host();
		await follow(stackJob(row, 'up', { via: up.via }), () => undefined);
		expect(up.calls.map((c) => [c.verb, c.missing])).toEqual([
			['pull', true],
			['build', undefined],
			['up', undefined],
			['config', undefined],
			['ps', undefined]
		]);
		// no limit on the whole time of a step that says how it is getting on
		expect(up.calls.slice(0, 3).every((c) => c.idleMs === 16 * 60_000)).toBe(true);
		const update = host();
		await follow(stackJob(row, 'update', { via: update.via }), () => undefined);
		expect(update.calls.map((c) => [c.verb, c.missing])).toEqual([
			['pull', false],
			['build', undefined],
			['up', undefined],
			['config', undefined],
			['ps', undefined]
		]);
	});

	it('can be given up while the images come: the agent is told, and nothing is started', async () => {
		resetJobs();
		let told = false;
		const slow = host({
			pull: (signal) =>
				new Promise((_done, fail) =>
					signal?.addEventListener('abort', () => {
						told = true;
						fail(new Error('cancelled'));
					})
				)
		});
		const job = stackJob(row, 'update', { via: slow.via });
		expect(job.cancellable).toBe(true);
		await vi.waitFor(() => expect(slow.calls).toHaveLength(1));
		expect(cancelJob(job.id)).toBe(true);
		await expect(follow(job, () => undefined)).rejects.toThrow();
		expect(told).toBe(true);
		expect(slow.calls.map((c) => c.verb)).toEqual(['pull']);
	});

	it('cannot be stopped any more once the containers change', async () => {
		resetJobs();
		let release: (v: object) => void = () => undefined;
		const started = host({ up: () => new Promise((done) => (release = done)) });
		const job = stackJob(row, 'up', { via: started.via });
		await vi.waitFor(() => expect(started.calls.map((c) => c.verb)).toContain('up'));
		expect(job.cancellable).toBe(false);
		expect(cancelJob(job.id)).toBe(false);
		release({ ok: true, output: '' });
		await follow(job, () => undefined);
		// what starts nothing is given up while it waits in the line, or not at all
		const down = stackJob(row, 'down', { via: host().via });
		await follow(down, () => undefined);
		expect(down.cancellable).toBe(false);
	});

	it('is stopped with the job it is a step of, and makes that one unstoppable in its turn', async () => {
		resetJobs();
		const outer = new AbortController();
		let release: (v: object) => void = () => undefined;
		const slow = host({
			pull: (signal) =>
				new Promise((done, fail) => {
					release = done;
					signal?.addEventListener('abort', () => fail(new Error('cancelled')));
				})
		});
		const job = stackJob(row, 'up', { via: slow.via, within: outer.signal });
		await vi.waitFor(() => expect(slow.calls).toHaveLength(1));
		outer.abort();
		await expect(follow(job, () => undefined)).rejects.toThrow();
		expect(slow.calls.map((c) => c.verb)).toEqual(['pull']);
		void release;
	});
});

// regression: `up -d` ends when the containers are started, not when their programs run
describe('the services of a stack after a start', () => {
	const row = { name: 'shop', dir: '/srv/stacks/shop', createdAt: '', updatedAt: '' };
	type State = { state: string; exitCode?: number; health?: string | null; restarts?: number };
	const sv = (service: string, s: State) => ({
		service,
		name: `shop-${service}-1`,
		state: s.state,
		exitCode: s.exitCode ?? 0,
		health: s.health ?? null,
		restarts: s.restarts ?? 0
	});
	const start = (looks: Record<string, State>[], config = '') => {
		resetJobs();
		let n = 0;
		const logs: string[] = [];
		const via: AgentLike = {
			call: ((op: string, params: { verb?: string; id?: string }) => {
				if (op === 'docker.logs') {
					logs.push(params.id ?? '');
					return Promise.resolve({ lines: [{ line: 'Error: no such table' }] });
				}
				if (op !== 'docker.compose' || params.verb !== 'ps')
					return Promise.resolve({ ok: true, output: params.verb === 'config' ? config : '' });
				const look = looks[Math.min(n++, looks.length - 1)];
				return Promise.resolve({
					ok: true,
					output: '',
					services: Object.entries(look).map(([k, v]) => sv(k, v))
				});
			}) as never
		};
		const lines: string[] = [];
		const done = follow(stackJob(row, 'up', { via }), (l) => lines.push(l));
		return { done, lines, logs, via, looks: () => n };
	};
	const fast = () => Object.assign(stackWatch, { ms: 40, againMs: 80, healthMs: 200, everyMs: 10 });

	it('passes when they stay up, and when one has done its work and ended', async () => {
		fast();
		const r = start([
			{
				web: { state: 'running' },
				db: { state: 'running', health: 'healthy' },
				migrate: { state: 'exited' }
			}
		]);
		await r.done;
		expect(r.looks()).toBeGreaterThan(1);
	});

	it.each([
		[
			'is started over and over',
			Array.from({ length: 60 }, (_, n) => ({
				web: { state: n % 2 ? 'restarting' : 'running', restarts: Math.floor(n / 2) }
			})),
			'web'
		],
		[
			'does not come back',
			[{ web: { state: 'running' } }, { web: { state: 'restarting' } }],
			'web'
		],
		[
			'ends with an error',
			[{ web: { state: 'running' }, job: { state: 'exited', exitCode: 3 } }],
			'job'
		],
		[
			'is found unhealthy',
			[
				{ db: { state: 'running', health: 'starting' } },
				{ db: { state: 'running', health: 'unhealthy' } }
			],
			'db'
		]
	])('fails the job when a service %s, with its last lines', async (_what, looks, service) => {
		fast();
		const r = start(looks);
		await expect(r.done).rejects.toThrow(service);
		expect(r.logs).toEqual([`shop-${service}-1`]);
		expect(r.lines).toContain('Error: no such table');
	});

	// regression: a program that ends after each step of changing its data for the new version, four
	// times within seconds, and runs from then on: each update put the version before back
	it('passes when one ended a few times and then stays up', async () => {
		fast();
		const r = start([
			{ web: { state: 'running' } },
			{ web: { state: 'restarting', restarts: 1 } },
			{ web: { state: 'running', restarts: 3 } },
			{ web: { state: 'running', restarts: 4 } }
		]);
		await r.done;
		// it went on looking after the last end (how often more is a matter of the machine)
		expect(r.looks()).toBeGreaterThan(4);
		expect(r.lines.join('\n')).toContain('web: it ended and is started again');
	});

	// regression: a state that could not be read once counted as "all of them run"
	it('asks again when the state cannot be read, and fails when it never can', async () => {
		Object.assign(stackWatch, { ms: 40, blindMs: 60, everyMs: 10 });
		const until = (reads: number) => {
			let n = 0;
			const via = {
				call: ((op: string, p: { verb?: string }) => {
					if (op !== 'docker.compose' || p.verb !== 'ps')
						return Promise.resolve({ ok: true, output: '', lines: [] });
					if (n++ < reads) return Promise.reject(new Error('compose ps: no answer'));
					return Promise.resolve({
						ok: true,
						output: '',
						services: [sv('web', { state: 'exited', exitCode: 1 })]
					});
				}) as never
			};
			return follow(stackJob(row, 'up', { via }), () => undefined);
		};
		await expect(until(1)).rejects.toThrow('web');
		await expect(until(Infinity)).rejects.toThrow('compose ps: no answer');
	});

	// regression: an empty list of services counted as "they run"
	it('fails when the start left no container, and waits a moment for the first', async () => {
		fast();
		await expect(start([{}]).done).rejects.toThrow(m.stacks_error_no_container());
		await start([{}, {}, { web: { state: 'running' } }]).done;
	});

	// regression: only the containers that were there were looked at, and a created one passed for up
	it('fails when a service of the file has fewer containers than it asks for', async () => {
		fast();
		const file = JSON.stringify({
			services: {
				web: { deploy: { replicas: 1 } },
				db: {},
				off: { scale: 0 },
				ext: { provider: {} }
			}
		});
		const up = { state: 'running' };
		await start([{ web: up }, { web: up, db: up }], file).done;
		await expect(start([{ web: up }], file).done).rejects.toThrow(
			m.stacks_error_service_absent({ services: 'db' })
		);
		for (const state of ['created', 'paused'])
			await expect(start([{ web: up, db: { state } }]).done).rejects.toThrow('db');
	});

	// regression: a job whose service had not said that it is well ended like any other
	it('ends as done and names the services that are not ready, also in the job that waited', async () => {
		fast();
		const { via, done } = start([{ db: { state: 'running', health: 'starting' } }]);
		await done;
		const outer = startJob(
			'store.install:x',
			(emit) => follow(stackJob(row, 'up', { via }), emit),
			{}
		);
		await follow(outer, () => undefined);
		expect(outer).toMatchObject({ status: 'ok', notReady: ['db'] });
	});

	// regression: a server that ended without an error passed for one that had done its work
	const DONE = 'service_completed_successfully';
	it('fails when a service that is to stay has ended, however well', async () => {
		fast();
		const file = JSON.stringify({
			services: {
				web: { ports: [{ target: 80 }], depends_on: { seed: { condition: DONE } } },
				seed: { restart: 'always', expose: ['1'] },
				once: {}
			}
		});
		const ended = { state: 'exited' };
		const up = { state: 'running' };
		await start([{ web: up, seed: ended, once: ended }], file).done;
		await expect(start([{ web: ended, seed: ended, once: ended }], file).done).rejects.toThrow(
			m.stacks_error_service_ended({ service: 'web' })
		);
	});

	// regression: a file that could not be read left what is missing unnoticed
	it('asks for the file again when it cannot be read, and fails when it never can', async () => {
		Object.assign(stackWatch, { ms: 30, blindMs: 80, everyMs: 10 });
		const until = (reads: number) => {
			const { via } = start([{ web: { state: 'running' } }], '{"services":{"web":{},"db":{}}}');
			resetJobs();
			let n = 0;
			const call = ((op: string, p: { verb?: string }, o: never) =>
				p.verb === 'config' && n++ < reads
					? Promise.reject(new Error('no answer'))
					: via.call(op as never, p as never, o)) as never;
			return follow(stackJob(row, 'up', { via: { call } }), () => undefined);
		};
		await expect(until(1)).rejects.toThrow('db');
		await expect(until(Infinity)).rejects.toThrow(m.stacks_error_unread({ why: 'no answer' }));
	});

	// regression: a resolved file cut in the middle was taken for one that asks for nothing
	it('does not take a broken answer for a file without needs', async () => {
		Object.assign(stackWatch, { ms: 30, blindMs: 60, everyMs: 10 });
		await expect(
			start([{ web: { state: 'running' } }], '{"services":{"web":').done
		).rejects.toThrow(/JSON/);
	});

	// regression: a stack with every service at zero copies failed for having no container
	it('accepts a stack that asks for no container', async () => {
		fast();
		const file = '{"services":{"web":{"deploy":{"replicas":0}}}}';
		await expect(start([{}], file).done).resolves.toBeDefined();
	});

	it('knows a service that stays by its health check, and one whose work ends', () => {
		const plan = stackPlan(
			JSON.stringify({
				services: {
					db: { healthcheck: { test: ['CMD', 'true'] } },
					off: { healthcheck: { disable: true } },
					app: { depends_on: { cache: { condition: 'service_healthy' } } },
					cache: {},
					// regression: a server that is started again after an error only was taken for a job
					site: { restart: 'on-failure:3', ports: [{ target: 80 }] },
					job: {},
					app2: { depends_on: { job: { condition: 'service_completed_successfully' } } }
				}
			})
		);
		expect([...plan.lasting].sort()).toEqual(['cache', 'db', 'site']);
		expect([...plan.ends]).toEqual(['job']);
	});

	// a worker whose file says nothing of it may have been meant to stay: only its owner knows
	it('says which service ended well when the file does not tell whether it may', async () => {
		fast();
		const ended = { state: 'exited' };
		const file = JSON.stringify({
			services: {
				web: { depends_on: { job: { condition: 'service_completed_successfully' } } },
				worker: { restart: 'on-failure' },
				job: {}
			}
		});
		const r = start([{ web: { state: 'running' }, worker: ended, job: ended }], file);
		await r.done;
		const said = r.lines.join('\n');
		expect(said).toContain(m.stacks_note_ended({ service: 'worker' }));
		expect(said).not.toContain(m.stacks_note_ended({ service: 'job' }));
	});

	it('knows later how many containers a service has, unless they were made since', () => {
		const at = '2026-12-30T12:00:00.000Z';
		const kept = { copies: '{"web":2}', copiesAt: at };
		expect(keptCopies(kept, [{ created: '2026-12-30T11:59:00.000Z' }])).toEqual({ web: 2 });
		expect(keptCopies(kept, [{ created: '2026-12-30T12:01:00.000Z' }])).toBeNull();
		expect(keptCopies({ copies: null, copiesAt: null }, [])).toBeNull();
	});

	it('waits for a health check to settle, but not for ever', async () => {
		fast();
		const r = start([{ db: { state: 'running', health: 'starting' } }]);
		await r.done;
		expect(r.lines.join('\n')).toContain('db: its health check has not said yet');
		// a container that was started again long ago is not one that fails now
		expect(serviceFailure(sv('web', { state: 'running', restarts: 7 }))).toBeNull();
		expect(serviceFailure(sv('web', { state: 'exited', exitCode: 0 }))).toBeNull();
	});
});
