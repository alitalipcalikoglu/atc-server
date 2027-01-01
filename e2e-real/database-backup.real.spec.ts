// The databases of the panel in a backup: the real dump of each engine through `docker exec` into a
// real restic repository. The agent's operations run from this checkout in this process. Root only;
// everything it makes is removed at the end.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	const actual = await importActual<typeof import('#lib/server/config.js')>();
	return { config: configOf(actual.config, state) };
});

import type { AgentLike } from '#lib/server/agent/client.js';
import { databaseStdin, dbTag } from '#lib/server/backup/backup-selection.js';
import { provisionDatabase } from '#lib/server/databases/containers.js';
import { createDatabase, databaseInput } from '#lib/server/databases/rows.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { follow } from '#lib/server/platform/jobs.js';
import { checkoutAgent, docker, needs } from './lib.js';
import { sql } from './sql.js';

const ready = process.getuid?.() === 0;
needs(ready, 'database-backup.real: skipped, it needs root');

const PREFIX = 'atc-real-dbb';

describe.skipIf(!ready)('databases in a backup', () => {
	let agent: AgentLike;
	const db = createDb(':memory:');

	beforeAll(async () => {
		agent = await checkoutAgent();
		state.appKey = Buffer.alloc(32, 5).toString('base64');
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-real-dbb-'));
		runMigrations(db);
	});
	afterAll(() => {
		const ours = (...cmd: string[]) =>
			docker(...cmd)
				.split('\n')
				.filter((n) => n.includes(PREFIX));
		const containers = ours('ps', '-a', '--format', '{{.Names}}');
		if (containers.length) docker('rm', '-f', ...containers);
		const volumes = ours('volume', 'ls', '-q');
		if (volumes.length) docker('volume', 'rm', ...volumes);
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	// regression: the agent refused the script that dumps MySQL as too long, in a backup only
	it.each([
		['mysql', '8.4', 5931],
		['mariadb', '11.8', 5932],
		['postgres', '18-alpine', 5933]
	])('saves %s', async (engine, version, port) => {
		const name = `${PREFIX} ${engine}`;
		const row = { ...createDatabase(databaseInput.parse({ name, engine, version }), db), port };
		await follow(provisionDatabase(row, { db, agent }), () => undefined);
		sql(row, 'create table kept as select 4711 as v');

		const repo = {
			kind: 'local' as const,
			path: join(state.dataDir, engine),
			password: 'x'.repeat(20)
		};
		await agent.call('restic.init', { repo, ownFolder: true });
		const s = databaseStdin(row);
		const { snapshotId } = await agent.call('restic.backup', {
			repo,
			paths: [],
			exclude: [],
			tags: ['db', dbTag(row.id)],
			stdinCommand: s.command,
			stdinEnv: s.env,
			stdinFilename: s.filename
		});
		const outFile = join(state.dataDir, `${engine}.sql`);
		await agent.call('restic.dump', {
			repo,
			snapshot: snapshotId!,
			path: `/${s.filename}`,
			outFile
		});
		// (the rows of PostgreSQL are packed, its statements are not)
		expect(readFileSync(outFile, 'utf8')).toMatch(/create table .*kept/i);
	});

	// regression: the page showed the size of every snapshot restored, 28 GB for a folder of 873 MB
	it('tells the room a repository takes, not the size of its snapshots restored', async () => {
		const data = join(state.dataDir, 'data');
		mkdirSync(data);
		writeFileSync(join(data, 'zeros'), Buffer.alloc(20 * 1024 * 1024));
		const repo = {
			kind: 'local' as const,
			path: join(state.dataDir, 'room'),
			password: 'x'.repeat(20)
		};
		await agent.call('restic.init', { repo, ownFolder: true });
		for (let i = 0; i < 2; i++)
			await agent.call('restic.backup', { repo, paths: [data], exclude: [], tags: ['files'] });
		const { storedSize, snapshotsCount } = await agent.call('restic.stats', { repo });
		expect(snapshotsCount).toBe(2);
		expect(storedSize).toBeGreaterThan(0);
		expect(storedSize).toBeLessThan(1024 * 1024);
	});
});
