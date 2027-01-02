// Going back to a chosen moment on real servers: a new database beside the one in use, and the one
// in use itself. The agent's operations run from this checkout in this process. Root only;
// everything it makes is removed at the end.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	const actual = await importActual<typeof import('#lib/server/config.js')>();
	return { config: configOf(actual.config, state) };
});

import type { AgentLike } from '#lib/server/agent/client.js';
import { updateDatabase } from '#lib/server/databases/changes.js';
import { destroyDatabase, provisionDatabase } from '#lib/server/databases/containers.js';
import { baseJob, listBases, setRewind, tendRewinds } from '#lib/server/databases/rewind.js';
import { logFolder, rewindFolder } from '#lib/server/databases/rewind-files.js';
import { rewindInPlace, rewindToNew } from '#lib/server/databases/rewind-restore.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	listDatabases
} from '#lib/server/databases/rows.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { follow } from '#lib/server/platform/jobs.js';
import { checkoutAgent, docker, needs } from './lib.js';
import { sql } from './sql.js';

const ready = process.getuid?.() === 0;
needs(ready, 'database-rewind.real: skipped, it needs root');

const PREFIX = 'atc-real-rewind';
const lines: string[] = [];
const say = (l: string) => void lines.push(l);

describe.skipIf(!ready)('going back to a moment', () => {
	let agent: AgentLike;
	const db = createDb(':memory:');
	const row = (id: string) => getDatabase(id, db)!;
	/** A moment with at least a second of nothing on both sides: what is chosen is a second. */
	const moment = async (): Promise<Date> => {
		await sleep(1100);
		const at = new Date();
		await sleep(1100);
		return at;
	};

	beforeAll(async () => {
		agent = await checkoutAgent();
		state.appKey = Buffer.alloc(32, 5).toString('base64');
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-real-rewind-'));
		runMigrations(db);
	});
	afterEach((t) => {
		if (t.task.result?.state === 'fail') console.error(lines.join('\n'));
		lines.length = 0;
	});
	afterAll(async () => {
		for (const d of listDatabases(db)) {
			await destroyDatabase(
				{ ...d, rewindDays: 1 },
				{ removeVolume: true, forget: true },
				db,
				agent
			);
			rmSync(rewindFolder(d.id), { recursive: true, force: true });
		}
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	it.each([
		['postgres', '18'],
		['postgres', '14-alpine'],
		['mysql', '9'],
		['mariadb', 'lts']
	])('%s %s: a new one beside it, and itself', async (engine, version) => {
		const made = createDatabase(
			databaseInput.parse({ name: `${PREFIX} ${engine} ${version}`, engine, version }),
			db,
			// the demo databases of this machine have the first ports
			Array.from({ length: 800 }, (_, i) => 5000 + i)
		);
		const { id } = made;
		const deps = { db, agent };
		await follow(provisionDatabase(made, deps), say);
		sql(made, 'create table early (n int)');
		await follow(setRewind(row(id), 7, deps), say);
		expect(listBases(id, db).map((b) => b.status)).toEqual(['ok']);
		// nothing to do so soon after
		await tendRewinds(deps);
		expect(listBases(id, db)).toHaveLength(1);

		sql(row(id), 'insert into early values (1)');
		sql(row(id), 'create table notes (id int primary key, body text)');
		sql(row(id), "insert into notes values (1, 'çay'), (2, 'kahve')");
		const good = await moment();
		sql(row(id), "update notes set body = 'yok'");
		sql(row(id), 'drop table early');

		// beside it: the one in use is not touched
		const beside = rewindToNew(row(id), good, `${PREFIX} ${engine} ${version} kopya`, deps);
		await follow(beside.job, say);
		const copy = row(beside.row.id);
		expect(copy.made).toBe(true);
		const all = 'select body from notes order by id';
		expect(sql(copy, all)).toBe('çay\nkahve');
		expect(sql(copy, 'select n from early')).toBe('1');
		expect(copy.passwordEnc).not.toBe(row(id).passwordEnc);
		expect(sql(row(id), all)).toBe('yok\nyok');

		// itself, after its account got another name: with the name and the password of now
		const named = row(id);
		await follow(
			updateDatabase(named, { name: named.name, dbUser: 'owner_two', expose: true }, deps),
			say
		);
		const before = row(id);
		const undo = (await follow(rewindInPlace(before, good, deps), say)) as { keptAs: string };
		const back = row(id);
		expect(back).toMatchObject({ dbUser: 'owner_two', port: before.port, rewindDays: 7 });
		expect(back.volume).not.toBe(before.volume);
		expect(sql(back, all)).toBe('çay\nkahve');
		const old = row(undo.keptAs);
		expect(old).toMatchObject({ volume: before.volume, rewindDays: null });
		docker('start', old.containerName);
		await vi.waitFor(() => expect(sql(old, all)).toBe('yok\nyok'), {
			timeout: 60_000,
			interval: 1000
		});
		docker('stop', old.containerName);

		// the log goes on from there, and to the last change too, with none after it
		expect(listBases(id, db).map((b) => b.closedAt !== null)).toEqual([true, false]);
		sql(back, "insert into notes values (3, 'su')");
		await sleep(1100);
		const again = rewindToNew(back, new Date(), `${PREFIX} ${engine} ${version} son`, deps);
		await follow(again.job, say);
		expect(sql(row(again.row.id), all)).toBe('çay\nkahve\nsu');

		// a second copy keeps the first and the log between them; with the window over, both go
		await follow(baseJob(back, deps), say);
		expect(listBases(id, db)).toHaveLength(3);
		const later = { ...deps, now: () => new Date(Date.now() + 8 * 86_400_000) };
		await follow(baseJob(back, later), say);
		expect(listBases(id, db)).toHaveLength(2);
		expect(readdirSync(`${rewindFolder(id)}/log`)).toEqual([back.volume]);
		expect(readdirSync(logFolder(back)).length).toBeGreaterThan(0);

		await follow(setRewind(back, null, deps), say);
		expect(existsSync(rewindFolder(id))).toBe(false);
		expect(sql(row(id), all)).toBe('çay\nkahve\nsu');
		expect(
			execFileSync('docker', ['ps', '-aq', '--filter', 'label=atc.database.restoring']).toString()
		).toBe('');
	});
});
