// MongoDB as a replica set of one: an app has transactions and change streams on it from outside the
// container, and it takes writes again after a restart, a new password and a change of the setting.
// Regression: it was made as a single server, and what needs a replica set (Prisma) did not work.
import { mkdtempSync, rmSync } from 'node:fs';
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
import { rotatePassword, updateDatabase } from '#lib/server/databases/changes.js';
import { connectionInfo } from '#lib/server/databases/connection.js';
import { answers, provisionDatabase } from '#lib/server/databases/containers.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	secretsOf
} from '#lib/server/databases/rows.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { follow } from '#lib/server/platform/jobs.js';
import { checkoutAgent, docker, needs } from './lib.js';

const ready = process.getuid?.() === 0;
needs(ready, 'mongo-replica.real: skipped, it needs root');

const TRANSACTION =
	's = db.getMongo().startSession(); s.startTransaction(); s.getDatabase(db.getName()).c.insertOne({ n: 1 }); s.commitTransaction(); print("committed " + db.c.countDocuments())';
const STREAM = 'c = db.c.watch(); db.c.insertOne({ n: 2 }); print("saw " + c.next().operationType)';

describe.skipIf(!ready)('a MongoDB of the panel', () => {
	let agent: AgentLike;
	const db = createDb(':memory:');
	const made: string[] = [];
	beforeAll(async () => {
		agent = await checkoutAgent();
		state.appKey = Buffer.alloc(32, 6).toString('base64');
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-real-mrs-'));
		runMigrations(db);
	});
	afterAll(() => {
		for (const id of made) {
			docker('rm', '-f', `atc-db-${id}`);
			docker('volume', 'rm', '-f', `atc-db-${id}-data`);
		}
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	it.each(['9.0', '7.0'])(
		'has transactions and change streams on %s, whatever was changed',
		async (version) => {
			const { id } = createDatabase(
				databaseInput.parse({ name: `atc-real-mrs ${version}`, engine: 'mongodb', version }),
				db
			);
			made.push(id);
			const row = () => getDatabase(id, db)!;
			/** As an app on the server does: from outside, with the address the panel gives. */
			const asked = (code: string): string =>
				docker(
					...['run', '--rm', '--network', 'host', `mongo:${version}`, 'mongosh', '--quiet'],
					...[connectionInfo(row(), secretsOf(row())).urlHost!, '--eval', code]
				);
			const quiet = () => undefined;
			await follow(provisionDatabase(row(), { db, agent }), quiet);
			expect(row().replicaSet).toBe(true);
			expect(asked(TRANSACTION)).toContain('committed 1');
			expect(asked(STREAM)).toContain('saw insert');

			// the password the container was made with is no longer the right one at this start
			await follow(rotatePassword(row(), { db, agent }), quiet);
			docker('restart', row().containerName);
			expect(await answers(row(), agent)).toBe(true);
			expect(asked(TRANSACTION)).toContain('committed 3');

			const patch = { name: row().name, expose: true };
			await follow(updateDatabase(row(), { ...patch, replicaSet: false }, { db, agent }), quiet);
			expect(await answers(row(), agent)).toBe(true);
			expect(() => asked(TRANSACTION)).toThrow();
			expect(asked('print("has " + db.c.countDocuments())')).toContain('has 3');
			await follow(updateDatabase(row(), { ...patch, replicaSet: true }, { db, agent }), quiet);
			expect(await answers(row(), agent)).toBe(true);
			expect(asked(TRANSACTION)).toContain('committed 4');
		},
		600_000
	);
});
