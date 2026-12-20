import { describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { stack } from './db/schema.js';
import { follow, resetJobs } from './jobs.js';
import type { AgentLike } from './agent/client.js';
import { composeServices, deleteStack, groupByProject } from './stacks.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

const db = createDb(':memory:');
runMigrations(db);
vi.mock('./db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => db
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
		const job = deleteStack(row as never, false, { forget, via, removed });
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
