import { describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { stack } from './db/schema.js';
import { follow, resetJobs } from './jobs.js';
import type { AgentLike } from './agent/client.js';
import {
	composeServices,
	createStack,
	deleteStack,
	groupByProject,
	stackJob,
	updateStack
} from './stacks.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

const db = createDb(':memory:');
runMigrations(db);
vi.mock('./db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => db
}));
const room = vi.hoisted(() => ({ asked: [] as string[][] }));
vi.mock('./room.js', async (importActual) => ({
	...(await importActual<object>()),
	needRoom: (...paths: string[]) => {
		room.asked.push(paths);
		return Promise.resolve();
	}
}));
vi.mock('./container-sites.js', async (importActual) => ({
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
					: Promise.resolve({ ok: true });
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

// audit 2026-12-23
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
		expect(mine.deleted()).toEqual([]);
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

// audit 2026-12-23: the room was looked for in /var/lib/docker whatever Docker's data folder was
describe('the room a stack needs', () => {
	const row = { name: 'shop', dir: '/srv/stacks/shop', createdAt: '', updatedAt: '' };
	const run = async (verb: 'up' | 'update' | 'down' | 'restart', status: () => Promise<object>) => {
		resetJobs();
		room.asked = [];
		const via: AgentLike = {
			call: ((op: string) =>
				op === 'docker.status' ? status() : Promise.resolve({ ok: true, output: '' })) as never
		};
		await follow(stackJob(row, verb, false, via), () => undefined);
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
