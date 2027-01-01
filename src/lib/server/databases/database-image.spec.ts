import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataPathOf } from '#lib/databases.js';
import { createDatabase, databaseInput, getDatabase } from '#lib/server/databases/rows.js';
import { listDumps } from '#lib/server/databases/dumps.js';
import * as m from '#lib/paraglide/messages.js';
import { changeVersion } from '#lib/server/databases/database-upgrade.js';
import { upgradeDatabase } from '#lib/server/databases/containers.js';
import { updateDatabase } from '#lib/server/databases/changes.js';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('updating the image of a database', { timeout: 20_000 }, () => {
	afterEach(resetJobs);

	async function upgrade(o: { imageUpdate: boolean; dumpExit?: number; health?: string }) {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const calls: string[] = [];
		const agent = {
			call: (op: string, params: { action?: string }) => {
				calls.push(params.action ?? op);
				if (op === 'docker.exec') return Promise.resolve({ exitCode: o.dumpExit ?? 0, bytes: 5 });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ health: o.health ?? 'healthy', state: 'running' });
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const containers = () =>
			Promise.resolve([
				{ name: row.containerName, state: 'running', imageUpdate: o.imageUpdate }
			] as never);
		const job = upgradeDatabase(row, { db, agent, containers, waitMs: 0 });
		// the new container is watched for three seconds
		await vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });
		return { job, calls, dumps: listDumps(row.id, 10, db) };
	}

	it('dumps first, then recreates the container and waits for it', async () => {
		const { job, calls, dumps } = await upgrade({ imageUpdate: true });
		expect(job.status).toBe('ok');
		expect(dumps[0].status).toBe('ok');
		// the new container is looked at several times before the old one goes
		const steps = calls.filter((c, i) => c !== 'fs.mkdir' && c !== calls[i - 1]);
		expect(steps).toEqual([
			'docker.image.pull',
			'docker.exec',
			'docker.container.inspect',
			'docker.image.config',
			'docker.container.rename',
			'stop',
			'docker.container.create',
			'docker.container.inspect',
			'remove',
			'docker.container.inspect'
		]);
	});
	it('touches nothing when the image is current or the dump fails', async () => {
		const current = await upgrade({ imageUpdate: false });
		expect(current.job.result).toEqual({ ok: true, changed: false });
		expect(current.calls).toEqual(['docker.image.pull']);
		const failed = await upgrade({ imageUpdate: true, dumpExit: 1 });
		expect(failed.job.status).toBe('failed');
		expect(failed.calls).not.toContain('remove');
	});
	it('names the dump when the new version does not answer', async () => {
		const { job, dumps } = await upgrade({ imageUpdate: true, health: 'starting' });
		expect(job.error).toContain(dumps[0].path);
	});
});

describe('where PostgreSQL keeps its data', { timeout: 20_000 }, () => {
	const of = (major: number) => [
		`PG_MAJOR=${major}`,
		`PGDATA=/var/lib/postgresql/${major < 18 ? 'data' : `${major}/docker`}`
	];
	afterEach(resetJobs);

	it('is the folder of the image, which moved with version 18', () => {
		expect(dataPathOf('postgres', of(16))).toBe('/var/lib/postgresql/data');
		expect(dataPathOf('postgres', of(18))).toBe('/var/lib/postgresql');
		expect(dataPathOf('postgres', [])).toBe('/var/lib/postgresql');
		expect(dataPathOf('mariadb', of(16))).toBe('/var/lib/mysql');
	});

	async function update(
		image: string[],
		o: { refuse?: boolean; runs?: string; tagged?: string } = {}
	) {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const calls: { op: string; params: Record<string, unknown> }[] = [];
		const agent = {
			call: (op: string, params: Record<string, unknown>) => {
				calls.push({ op, params });
				if (op === 'docker.image.config') return Promise.resolve({ env: image, id: o.tagged });
				if (op === 'docker.container.inspect')
					return Promise.resolve({
						state: 'running',
						imageId: o.runs,
						imageEnv: of(16),
						mounts: [
							{ type: 'volume', source: row.volume, destination: '/var/lib/postgresql' },
							{ type: 'volume', source: ANONYMOUS, destination: '/var/lib/postgresql/data' }
						]
					});
				if (op === 'docker.container.create' && o.refuse)
					return Promise.reject(new Error('port is already allocated'));
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const patch = { name: 'Shop', expose: false };
		const job = updateDatabase(row, patch, { db, agent });
		// the new container is watched for three seconds
		await vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });
		return { job, calls, volume: getDatabase(row.id, db)!.volume, row };
	}
	const ANONYMOUS = 'a'.repeat(64);

	// regression: the volume of a 16 was mounted one folder too high, its data went into an
	// unnamed volume, and changing a setting started the database empty
	it('stays with the data of an older version when the container is replaced', async () => {
		const { job, calls, volume } = await update(of(16));
		expect(job.error).toBeNull();
		expect(calls.find((c) => c.op === 'docker.container.create')!.params.volumes).toEqual([
			{ name: ANONYMOUS, path: '/var/lib/postgresql/data' }
		]);
		expect(volume).toBe(ANONYMOUS);
	});
	// regression: made again from the tag, a database started on whatever image the tag had
	// come to name, without a dump
	it('is made again from the image it runs, not from the one its tag names by now', async () => {
		const moved = await update(of(16), { runs: 'sha256:old', tagged: 'sha256:new' });
		expect(moved.job.error).toBeNull();
		const made = moved.calls.find((c) => c.op === 'docker.container.create')!.params;
		expect(made.image).toBe('sha256:old');
		// the name stays known: the list shows it, and its newer copy as an update
		expect(made.labels).toMatchObject({ 'atc.image': moved.row.image, 'atc.database': 'shop' });
		expect(moved.job.lines.join('\n')).toContain('the one in use stays');
		resetJobs();
		const same = await update(of(16), { runs: 'sha256:old', tagged: 'sha256:old' });
		const again = same.calls.find((c) => c.op === 'docker.container.create')!.params;
		expect(again.image).toBe(same.row.image);
		expect(again.labels).not.toHaveProperty('atc.image');
	});
	it('touches nothing when the image is of another major version', async () => {
		const { job, calls } = await update(of(18));
		expect(job.status).toBe('failed');
		expect(job.error).toContain('18');
		expect(calls.map((c) => c.op)).toEqual(['docker.container.inspect', 'docker.image.config']);
	});
	it('runs the old container again when the new one cannot be created', async () => {
		const { job, calls, row } = await update(of(16), { refuse: true });
		expect(job.error).toContain('already allocated');
		const last = calls.slice(-2);
		expect(last[0]).toMatchObject({
			op: 'docker.container.rename',
			params: { name: row.containerName }
		});
		expect(last[1].params).toMatchObject({ id: row.containerName, action: 'start' });
	});
});

describe('moving to another version', { timeout: 20_000 }, () => {
	afterEach(resetJobs);

	/** The dump does not load into the new version; `back`: whether the old one answers again. */
	async function fails(back: boolean) {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'mysql' }), db);
		const made: Record<string, unknown>[] = [];
		let over = false;
		const agent = {
			call: (op: string, p: Record<string, unknown>) => {
				if (op === 'docker.container.create') made.push(p);
				if (op === 'docker.image.config') return Promise.resolve({ env: [], id: 'sha256:new' });
				if (op === 'docker.exec') {
					if (p.stdinFile) over = true;
					return Promise.resolve({ exitCode: p.stdinFile ? 1 : 0, bytes: 5 });
				}
				if (op === 'docker.container.inspect')
					return Promise.resolve({
						state: 'running',
						health: over && !back && p.id === row.containerName ? 'starting' : 'healthy',
						imageId: 'sha256:old',
						mounts: [{ type: 'volume', source: row.volume, destination: '/var/lib/mysql' }]
					});
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const job = changeVersion(row, '8.4', { db, agent, waitMs: 0 });
		await vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 15_000 });
		return { job, made, row };
	}

	// regression: the old data was opened with whatever image the tag named by then, which
	// changed its files for good; the old container could not start on them any more
	it('opens the old data with the image the database runs', async () => {
		const { job, made, row } = await fails(true);
		expect(made[0]).toMatchObject({ image: 'sha256:old', labels: { 'atc.image': row.image } });
		expect(made[1].image).toBe('mysql:8.4');
		expect(job.error).toContain('restore exited');
		expect(job.lines.at(-1)).toContain('runs as it did');
	});
	// regression: the log said that the database ran as it did, and nobody had asked it
	it('says when the old version does not answer after the way back', async () => {
		const { job } = await fails(false);
		expect(job.error).toBe(m.db_error_version_back({ error: 'restore exited with 1' }));
		expect(job.lines.join('\n')).not.toContain('runs as it did');
	});
});
