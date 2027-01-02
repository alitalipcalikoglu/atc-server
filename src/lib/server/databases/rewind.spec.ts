import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import * as m from '#lib/paraglide/messages.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { LOG_DIR } from '#lib/server/databases/engines/rewind-parts.js';
import {
	baseDue,
	baseFor,
	baseJob,
	basesToDrop,
	closeLog,
	listBases,
	rewindView,
	setRewind,
	tendRewinds,
	whileRead
} from '#lib/server/databases/rewind.js';
import { baseFolder, logFolder, rewindFolder } from '#lib/server/databases/rewind-files.js';
import {
	momentProblem,
	rewindInPlace,
	rewindToNew,
	sweepRewinds
} from '#lib/server/databases/rewind-restore.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	listDatabases
} from '#lib/server/databases/rows.js';
import { containerNamed } from '#lib/server/databases/containers.js';
import type { BaseRow, Engine } from '#lib/server/databases/types.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { database, dbBase } from '#lib/server/db/schema.js';
import { follow, resetJobs } from '#lib/server/platform/jobs.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { ENGINE_IDS } from '#lib/databases.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Noon on this machine: a copy that is only a little late waits for the night. */
const NOW = new Date(2027, 0, 20, 12);
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

const base = (id: number, ended: number, more: Partial<BaseRow> = {}): BaseRow => ({
	id,
	databaseId: 'shop',
	volume: 'v1',
	image: 'postgres:18',
	imageId: 'i1',
	dbName: 'shop',
	dbUser: 'shop',
	path: `/var/lib/atc-rewind/shop/base/${id}`,
	size: 1,
	status: 'ok',
	error: null,
	startedAt: ago(ended + 60_000),
	finishedAt: ago(ended),
	closedAt: null,
	...more
});

describe('the copies a database goes back with', () => {
	it('takes the newest copy from before the moment whose log reaches it', () => {
		const all = [
			base(1, 5 * DAY, { closedAt: ago(3 * DAY) }),
			base(2, 2 * DAY, { volume: 'v2' }),
			base(3, DAY, { volume: 'v2', status: 'failed' })
		];
		const at = (ms: number) => baseFor(all, new Date(NOW.getTime() - ms))?.id ?? null;
		expect([at(6 * DAY), at(4 * DAY), at(2.5 * DAY), at(HOUR)]).toEqual([null, 1, null, 2]);
	});

	it('keeps one copy from before the window, and only the newest on a tight disk', () => {
		const all = [base(1, 9 * DAY), base(2, 8 * DAY), base(3, 3 * DAY), base(4, HOUR)];
		const gone = (days: number, tight = false) =>
			basesToDrop(all, days, NOW, tight).map((b) => b.id);
		expect(gone(7)).toEqual([1]);
		expect(gone(30)).toEqual([]);
		expect(gone(7, true)).toEqual([1, 2, 3]);
	});

	it('is due for another volume, name or image, at night when it is old, and not right after a failure', () => {
		const row = { volume: 'v1', dbName: 'shop', dbUser: 'shop', rewindDays: 7 };
		const due = (b: BaseRow[], change = {}, image = 'i1', now = NOW) =>
			baseDue({ ...row, ...change }, b, image, now);
		expect(due([])).toBe(true);
		expect(due([base(1, HOUR)])).toBe(false);
		expect(due([base(1, HOUR)], { volume: 'v2' })).toBe(true);
		expect(due([base(1, HOUR)], { dbUser: 'owner' })).toBe(true);
		expect(due([base(1, HOUR)], {}, 'i2')).toBe(true);
		// seven days: every 42 hours, in the night after that
		const night = new Date(2027, 0, 20, 2);
		expect(due([base(1, 2.2 * DAY)])).toBe(false);
		expect(due([base(1, 2.2 * DAY)], {}, 'i1', night)).toBe(true);
		expect(due([base(1, 3 * DAY)])).toBe(true);
		const failed = (ms: number) => base(2, ms, { status: 'failed' });
		expect(due([base(1, 3 * DAY), failed(10 * 60_000)])).toBe(false);
		expect(due([base(1, 3 * DAY), failed(2 * HOUR)])).toBe(true);
	});
});

describe('what the engines are started with', () => {
	it('writes a log only when it is asked to, and can for three engines', () => {
		const names = { dbName: 'shop', dbUser: 'shop' };
		const secrets = { password: 'pw', rootPassword: 'root' };
		const cmd = (engine: Engine, log: boolean) =>
			(engineOf({ engine }).container(names, secrets, { log }).cmd ?? []).join(' ');
		const able = ENGINE_IDS.filter((engine) => engineOf({ engine }).rewind);
		expect(able).toEqual(['postgres', 'mysql', 'mariadb']);
		for (const engine of able) {
			expect(cmd(engine, true)).toContain(LOG_DIR);
			expect(cmd(engine, false)).not.toContain(LOG_DIR);
		}
		expect(cmd('mysql', true)).not.toContain('--disable-log-bin');
		expect(cmd('mysql', false)).toContain('--disable-log-bin');
		// regression: with pipefail, `grep -q` failed the check whenever it was faster than the help
		expect(engineOf({ engine: 'mysql' }).rewind!.able.join(' ')).not.toContain('grep -q');
		// the same dump as by hand, which also says where it stands in the log
		const dump = engineOf({ engine: 'mysql' }).rewind!.base(names, secrets).cmd.join(' ');
		expect(dump).toContain('mysqldump -uroot --source-data=2 --single-transaction');
	});
});

/** A server of one database: its container, what is in its folders, and every command it was given. */
function setup(
	engine: Engine = 'postgres',
	answer: (cmd: string) => number | string[] = () => 0,
	more: { err?: string[] } = {}
) {
	const db = testDb();
	const made = createDatabase(databaseInput.parse({ name: 'Shop', engine }), db);
	db.update(database).set({ made: true }).run();
	const files = new Map<string, Set<string>>();
	const calls: { op: string; id?: string; cmd?: string; params: Record<string, unknown> }[] = [];
	const binds = new Map<string, { source: string; target: string }[]>();
	const call = vi.fn((op: string, p: Record<string, unknown>, opts?: { onEvent?: Say }) => {
		const cmd = (p.cmd as string[] | undefined)?.join(' ');
		calls.push({ op, id: (p.id ?? p.name) as string, cmd, params: p });
		if (op === 'docker.container.create')
			binds.set(p.name as string, p.binds as { source: string; target: string }[]);
		if (op === 'docker.container.inspect')
			return Promise.resolve({
				state: 'running',
				health: 'healthy',
				imageId: 'i1',
				imageEnv: [],
				mounts: [
					{
						type: 'volume',
						source: getDatabase(made.id, db)!.volume,
						destination: '/var/lib/postgresql'
					},
					...(binds.get(p.id as string) ?? []).map((b) => ({
						type: 'bind',
						source: b.source,
						destination: b.target
					}))
				]
			});
		if (op === 'docker.image.config') return Promise.resolve({ id: 'i1', env: [] });
		if (op === 'docker.volumes') return Promise.resolve({ volumes: [] });
		if (op === 'fs.list')
			return Promise.resolve({
				entries: [...(files.get(p.path as string) ?? [])].map((name) => ({ name }))
			});
		if (op === 'fs.delete') {
			for (const path of p.paths as string[]) {
				const cut = path.lastIndexOf('/');
				files.get(path.slice(0, cut))?.delete(path.slice(cut + 1));
			}
			return Promise.resolve({ ok: true });
		}
		if (op === 'fs.du') return Promise.resolve({ bytes: 4096, files: 0 });
		if (op === 'docker.exec') {
			const said = answer(cmd!);
			if (said === 9)
				for (const line of more.err ?? []) opts?.onEvent?.('log', { stream: 'err', line });
			if (Array.isArray(said))
				for (const line of said) opts?.onEvent?.('log', { stream: 'out', line });
			const out = p.stdoutFile as string | undefined;
			if (out) {
				const cut = out.lastIndexOf('/');
				const folder = out.slice(0, cut);
				files.set(folder, (files.get(folder) ?? new Set()).add(out.slice(cut + 1)));
			}
			return Promise.resolve({ exitCode: typeof said === 'number' ? said : 0, bytes: 99 });
		}
		return Promise.resolve({ ok: true, id: 'c1' });
	});
	const deps = { db, agent: { call } as never, waitMs: 0, room: () => Promise.resolve(null) };
	const row = () => getDatabase(made.id, db)!;
	return { db, deps, files, calls, row, id: made.id };
}
type Say = (event: string, data: unknown) => void;
const quiet = () => undefined;

describe('turning it on and off', { timeout: 30_000 }, () => {
	afterEach(resetJobs);

	it('starts the database with its log, takes a copy, and removes all of it again', async () => {
		const s = setup();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		expect(s.row().rewindDays).toBe(3);
		const created = s.calls.find((c) => c.op === 'docker.container.create')!;
		expect(created.params.binds).toEqual([
			{ source: logFolder(s.row()), target: LOG_DIR, readOnly: false }
		]);
		expect(created.cmd).toContain('archive_mode=on');
		expect(listBases(s.id, s.db)).toMatchObject([{ status: 'ok', size: 99, imageId: 'i1' }]);
		expect(await rewindView(s.row(), s.deps)).toMatchObject({
			days: 3,
			bytes: 4096,
			last: { status: 'ok' }
		});
		// another number of days restarts nothing
		const before = s.calls.length;
		await follow(setRewind(s.row(), 5, s.deps), quiet);
		expect(s.row().rewindDays).toBe(5);
		expect(s.calls.slice(before).map((c) => c.op)).not.toContain('docker.container.create');

		await follow(setRewind(s.row(), null, s.deps), quiet);
		expect(s.row().rewindDays).toBeNull();
		expect(listBases(s.id, s.db)).toEqual([]);
		expect(s.calls.findLast((c) => c.op === 'fs.delete')!.params).toEqual({
			paths: [rewindFolder(s.id)],
			recursive: true
		});
	});

	it('changes nothing when the image cannot do it', async () => {
		const s = setup('postgres', (cmd) => (cmd.includes('--no-manifest') ? 1 : 0));
		await expect(follow(setRewind(s.row(), 3, s.deps), quiet)).rejects.toThrow(
			m.rewind_error_image({ image: s.row().image })
		);
		expect(s.row().rewindDays).toBeNull();
		expect(s.calls.map((c) => c.op)).not.toContain('docker.container.rename');
	});

	it('tells of a copy that fails and of a log that is not written, and leaves no half file', async () => {
		let broken = '';
		const s = setup('postgres', (cmd) => (broken && cmd.includes(broken) ? 1 : 0));
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		broken = 'exec pg_basebackup';
		await expect(follow(baseJob(s.row(), s.deps), quiet)).rejects.toThrow('exited with 1');
		expect(listBases(s.id, s.db).map((b) => b.status)).toEqual(['ok', 'failed']);
		expect(s.files.get(baseFolder(s.id))!.size).toBe(1);
		broken = 'pg_stat_archiver';
		await expect(tendRewinds(s.deps)).rejects.toThrow('Shop: log: exited with 1');
	});

	// regression: the looks between two tries went well, and no notification ever came of the failures
	it('says at every look that the newest copy failed', async () => {
		let broken = '';
		const s = setup('postgres', (cmd) => (broken && cmd.includes(broken) ? 1 : 0));
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		s.db.update(dbBase).set({ volume: 'another' }).run();
		broken = 'exec pg_basebackup';
		for (let look = 0; look < 3; look++)
			await expect(tendRewinds(s.deps)).rejects.toThrow('copy: exited with 1');
		expect(s.calls.filter((c) => c.cmd?.includes(broken))).toHaveLength(2);
	});

	// regression: MariaDB turns its log off when the disk is full, and what came after was lost in silence
	it('notices a MariaDB without its log, and begins with a new copy after that', async () => {
		let off = false;
		let code = 1;
		const s = setup('mariadb', (cmd) => (off && cmd.includes('SHOW MASTER STATUS') ? code : 0));
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		off = true;
		// a server that is only starting says nothing about its log
		await expect(tendRewinds(s.deps)).rejects.toThrow('log: exited with 1');
		expect(listBases(s.id, s.db)[0].closedAt).toBeNull();
		code = 9;
		await expect(tendRewinds(s.deps)).rejects.toThrow('log: exited with 9');
		const [first] = listBases(s.id, s.db);
		expect(Date.parse(first.closedAt!)).toBeLessThan(Date.now() - 9 * 60_000);
		// a moment from before that is still there, whatever the log does now
		const before = new Date(Date.now() - 20 * 60_000);
		s.db
			.update(dbBase)
			.set({ finishedAt: new Date(before.getTime() - 1000).toISOString() })
			.run();
		await follow(rewindToNew(s.row(), before, 'Shop eski', s.deps).job, quiet);
		off = false;
		await tendRewinds(s.deps);
		expect(listBases(s.id, s.db).at(-1)).toMatchObject({ status: 'ok', closedAt: null });
	});

	// regression: the hole was taken to begin ten minutes before the look, however late that came
	it('takes the hole in the log of a MariaDB to begin at its last write', async () => {
		let off = false;
		const since = Math.floor(Date.now() / 1000) - 5 * 3600;
		const s = setup('mariadb', (cmd) => (off && cmd.includes('SHOW MASTER STATUS') ? 9 : 0), {
			err: [`last written: ${since}`]
		});
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		off = true;
		await expect(tendRewinds(s.deps)).rejects.toThrow('exited with 9');
		expect(listBases(s.id, s.db)[0].closedAt).toBe(new Date(since * 1000).toISOString());
	});

	// regression: a second "off" from another tab made the container again
	it('leaves one that is off alone when it is turned off again', async () => {
		const s = setup();
		const made = () => s.calls.filter((c) => c.op === 'docker.container.create').length;
		const before = made();
		await follow(setRewind(s.row(), null, s.deps), quiet);
		expect(made()).toBe(before);
	});

	// regression: cut while it was turned off, its copies and its log stayed for ever
	it('removes what one that was turned off in the middle left', async () => {
		const s = setup();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		s.db.update(database).set({ rewindDays: null }).run();
		await tendRewinds(s.deps);
		expect(listBases(s.id, s.db)).toEqual([]);
		expect(s.calls.filter((c) => c.op === 'fs.delete').at(-1)?.params.paths).toEqual([
			rewindFolder(s.id)
		]);
	});

	// regression: turned on again before that, a copy from before the time without a log was offered
	it('begins anew when it is turned on again after a cut', async () => {
		const s = setup();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		const old = listBases(s.id, s.db)[0];
		s.db
			.update(dbBase)
			.set({ path: `${old.path}x` })
			.run();
		s.files.get(baseFolder(s.id))!.add(`${old.path.split('/').at(-1)}x`);
		s.db.update(database).set({ rewindDays: null }).run();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		expect(listBases(s.id, s.db).map((b) => b.path)).not.toContain(`${old.path}x`);
		expect(listBases(s.id, s.db)).toHaveLength(1);
	});

	// regression: the log filled the disk between two copies
	it('gives the older days up when the disk gets full between two copies', async () => {
		const s = setup();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		const old = listBases(s.id, s.db)[0];
		s.db
			.insert(dbBase)
			.values({ ...old, id: old.id + 1, path: `${old.path}x` })
			.run();
		s.files.get(baseFolder(s.id))!.add(`${old.path.split('/').at(-1)}x`);
		await tendRewinds(s.deps);
		expect(listBases(s.id, s.db)).toHaveLength(2);
		await tendRewinds({ ...s.deps, room: () => Promise.resolve({} as never) });
		expect(listBases(s.id, s.db).map((b) => b.path)).toEqual([`${old.path}x`]);
	});

	// regression: a start that took long turned it off in the record while the log went on for ever
	it('stays on when the database is slow to start with its log', async () => {
		const s = setup();
		const call = (s.deps.agent as { call: (...a: unknown[]) => Promise<object> }).call;
		const agent = {
			call: async (op: string, p: unknown, o: unknown) => ({
				...(await call(op, p, o)),
				...(op === 'docker.container.inspect' && { health: 'starting' })
			})
		} as never;
		await expect(follow(setRewind(s.row(), 3, { ...s.deps, agent }), quiet)).rejects.toThrow(
			'does not answer'
		);
		expect(s.row().rewindDays).toBe(3);
		// the next look takes the copy
		await tendRewinds(s.deps);
		expect(listBases(s.id, s.db)).toMatchObject([{ status: 'ok' }]);
	});

	// regression: the first of two that read it took the mark of both away
	it('removes nothing while anybody reads the copies', async () => {
		const s = setup();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		const purges = () => s.calls.filter((c) => c.cmd?.includes('-mmin')).length;
		const before = purges();
		await whileRead(s.id, async () => {
			await whileRead(s.id, () => Promise.resolve());
			await follow(baseJob(s.row(), s.deps), quiet);
			expect(purges()).toBe(before);
		});
		await follow(baseJob(s.row(), s.deps), quiet);
		expect(purges()).toBe(before + 1);
	});

	it('takes a copy at the next look when the files of the ones it knows are not on this server', async () => {
		const s = setup();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		const [known] = listBases(s.id, s.db);
		await tendRewinds(s.deps);
		expect(listBases(s.id, s.db)).toEqual([known]);
		s.files.clear();
		await tendRewinds(s.deps);
		const left = listBases(s.id, s.db);
		expect(left).toHaveLength(1);
		expect(s.files.get(baseFolder(s.id))).toEqual(new Set([left[0].path.split('/').at(-1)]));
		expect(s.calls.filter((c) => c.cmd?.includes('exec pg_basebackup'))).toHaveLength(2);
	});

	it('takes what a cut copy left and records without a file away with the next copy', async () => {
		const s = setup();
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		s.files.get(baseFolder(s.id))!.add('half.tar.gz');
		s.db
			.insert(dbBase)
			.values({ ...base(50, 0), databaseId: s.id, status: 'running' })
			.run();
		s.db
			.insert(dbBase)
			.values({ ...base(51, 0), databaseId: s.id, volume: s.row().volume })
			.run();
		const later = { ...s.deps, now: () => new Date(Date.now() + 1000) };
		await follow(baseJob(s.row(), later), quiet);
		const left = listBases(s.id, s.db);
		expect(left).toHaveLength(2);
		expect([...s.files.get(baseFolder(s.id))!].sort()).toEqual(
			left.map((b) => b.path.slice(b.path.lastIndexOf('/') + 1)).sort()
		);
	});
});

describe('going back', { timeout: 30_000 }, () => {
	afterEach(resetJobs);

	async function kept(answer?: (cmd: string) => number | string[]) {
		const s = setup('postgres', answer);
		await follow(setRewind(s.row(), 3, s.deps), quiet);
		// the copy ended a minute ago
		s.db
			.update(dbBase)
			.set({ finishedAt: new Date(Date.now() - 60_000).toISOString() })
			.run();
		s.calls.length = 0;
		return s;
	}
	const at = () => new Date(Date.now() - 30_000);

	it('makes a new one from the copy and the log, and leaves the one in use alone', async () => {
		const s = await kept();
		expect(momentProblem(s.row(), new Date(Date.now() + HOUR), s.deps)).toBe(
			m.rewind_error_future()
		);
		expect(momentProblem(s.row(), new Date(Date.now() - HOUR), s.deps)).toBe(
			m.rewind_error_no_copy()
		);
		const { row, job } = rewindToNew(s.row(), at(), 'Shop eski', s.deps);
		await follow(job, quiet);
		const made = getDatabase(row.id, s.db)!;
		expect(made).toMatchObject({ made: true, rewindDays: null, dbName: 'shop' });
		const own = s.calls.filter((c) => c.id === s.row().containerName).map((c) => c.op);
		expect(own).not.toContain('docker.container.action');
		// read only, both of them
		const helper = s.calls.find((c) => c.op === 'docker.container.create')!;
		expect(helper.id).toBe(`${made.containerName}-restoring`);
		expect((helper.params.binds as { readOnly: boolean }[]).map((b) => b.readOnly)).toEqual([
			true,
			true
		]);
		// it has a password of its own
		expect(s.calls.some((c) => c.cmd?.includes('ALTER ROLE "shop" PASSWORD'))).toBe(true);
	});

	it('plays the whole log when nothing was changed after the moment', async () => {
		const s = await kept();
		let tries = 0;
		const call = (s.deps.agent as { call: (...a: unknown[]) => Promise<unknown> }).call;
		const agent = {
			call: (op: string, p: { cmd?: string[] }, o: unknown) =>
				op === 'docker.exec' && p.cmd?.[2]?.includes('pg_ctl') && p.cmd.at(-1) !== ''
					? (tries++, Promise.resolve({ exitCode: 3, bytes: 0 }))
					: call(op, p, o)
		} as never;
		const { job } = rewindToNew(s.row(), at(), 'Shop eski', { ...s.deps, agent });
		await follow(job, quiet);
		expect(tries).toBe(1);
	});

	// regression: of a database that was down, an older state was given for the one asked for
	it('does not take the end of the log for the moment while the database is down', async () => {
		const s = await kept((cmd) => (cmd.includes('pg_ctl') ? 3 : 0));
		const call = (s.deps.agent as { call: (...a: unknown[]) => Promise<object> }).call;
		const down = s.row().containerName;
		const agent = {
			call: async (op: string, p: { id?: string }, o: unknown) => ({
				...(await call(op, p, o)),
				...(op === 'docker.container.inspect' && p.id === down && { state: 'exited' })
			})
		} as never;
		const { job } = rewindToNew(s.row(), at(), 'Shop eski', { ...s.deps, agent });
		await expect(follow(job, quiet)).rejects.toThrow(m.rewind_error_log_open());
		expect(listDatabases(s.db).map((d) => d.name)).toEqual(['Shop']);
	});

	// regression: the log already had the new name, and the password was set for the old one
	it('renames what the log renamed after the copy', async () => {
		const s = await kept();
		s.db.update(database).set({ dbUser: 'owner' }).run();
		await follow(rewindToNew(s.row(), at(), 'Shop eski', s.deps).job, quiet);
		const cmds = s.calls.map((c) => c.cmd ?? '');
		const renamed = cmds.findIndex((c) => c.includes('ALTER ROLE "owner" RENAME TO "shop"'));
		expect(renamed).toBeGreaterThan(-1);
		expect(cmds.findIndex((c) => c.includes('ALTER ROLE "shop" PASSWORD'))).toBeGreaterThan(
			renamed
		);
	});

	// regression: "try the setup again" made an empty server under the name of the old data
	it('removes a new one the panel ended in the middle of, and no other', async () => {
		const s = await kept();
		const half = createDatabase(databaseInput.parse({ name: 'Yarim', engine: 'postgres' }), s.db);
		const plain = createDatabase(databaseInput.parse({ name: 'Yeni', engine: 'postgres' }), s.db);
		s.db
			.update(database)
			.set({ volume: `${half.volume}-x` })
			.where(eq(database.id, half.id))
			.run();
		const call = (s.deps.agent as { call: (...a: unknown[]) => Promise<object> }).call;
		const agent = {
			call: (op: string, p: { id?: string }, o: unknown) => {
				// the helper is gone already, whoever removed it
				if (op === 'docker.containers') return Promise.resolve({ containers: [] });
				return op === 'docker.container.inspect' && p.id === half.containerName
					? Promise.reject(new AgentError('not_found', 'no such container'))
					: call(op, p, o);
			}
		} as never;
		// one whose data is whole and only did not start is kept: it is started again from its page
		const whole = createDatabase(databaseInput.parse({ name: 'Tam', engine: 'postgres' }), s.db);
		s.db
			.update(database)
			.set({ volume: `${whole.volume}-x`, made: true })
			.where(eq(database.id, whole.id))
			.run();
		expect(await containerNamed(agent, half.containerName)).toBeNull();
		expect(await sweepRewinds(agent, s.db)).toBe(1);
		expect(
			listDatabases(s.db)
				.map((d) => d.id)
				.sort()
		).toEqual([s.id, plain.id, whole.id].sort());
		expect(s.calls.at(-1)).toMatchObject({ op: 'docker.volume.remove', id: `${half.volume}-x` });
	});

	it('leaves nothing of a new one that failed', async () => {
		const s = await kept((cmd) => (cmd.includes('tar -xf') ? 1 : 0));
		const { job } = rewindToNew(s.row(), at(), 'Shop eski', s.deps);
		await expect(follow(job, quiet)).rejects.toThrow('exited with 1');
		expect(listDatabases(s.db).map((d) => d.name)).toEqual(['Shop']);
		expect(s.calls.at(-1)!.op).toBe('docker.volume.remove');
	});

	it('takes the place of the database, keeps its data of now, and begins a new log', async () => {
		const s = await kept();
		const before = s.row();
		const r = (await follow(rewindInPlace(before, at(), s.deps), quiet)) as { keptAs: string };
		expect(s.row().volume).not.toBe(before.volume);
		expect(s.row()).toMatchObject({ port: before.port, passwordEnc: before.passwordEnc });
		expect(getDatabase(r.keptAs, s.db)).toMatchObject({ volume: before.volume, rewindDays: null });
		const [old, next] = listBases(s.id, s.db);
		expect(old.volume).toBe(before.volume);
		expect(old.closedAt).not.toBeNull();
		expect(next).toMatchObject({ volume: s.row().volume, closedAt: null });
	});

	it('stays as it is when the log cannot be played', async () => {
		const s = await kept((cmd) => (cmd.includes('pg_ctl') ? 1 : 0));
		const before = s.row();
		await expect(follow(rewindInPlace(before, at(), s.deps), quiet)).rejects.toThrow();
		expect(s.row()).toEqual(before);
		expect(s.calls.map((c) => c.op)).not.toContain('docker.container.rename');
		expect(
			s.db.select().from(dbBase).where(eq(dbBase.databaseId, s.id)).all()[0].closedAt
		).toBeNull();
	});

	it('goes on when the engine has lost the image of the copy', async () => {
		const s = await kept();
		const call = (s.deps.agent as { call: (...a: unknown[]) => Promise<unknown> }).call;
		const agent = {
			call: (op: string, p: { image?: string }, o: unknown) =>
				op === 'docker.image.config' && p.image === 'i1'
					? Promise.reject(new AgentError('not_found', 'no such image'))
					: call(op, p, o)
		} as never;
		await follow(rewindToNew(s.row(), at(), 'Shop eski', { ...s.deps, agent }).job, quiet);
		expect(s.calls.map((c) => c.op)).toContain('docker.image.pull');
	});
});

// regression: gone back right after a change of its settings, the log was closed before the new
// container took questions, and the work failed
it('waits for a database that was started a moment ago before it closes the log', async () => {
	const health = ['starting', 'starting', 'healthy'];
	const said: string[] = [];
	const call = (op: string) => {
		said.push(op);
		return Promise.resolve(
			op === 'docker.container.inspect'
				? { state: 'running', health: health.shift() }
				: { exitCode: 0, bytes: 0 }
		);
	};
	const db = testDb();
	const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'mariadb' }), db);
	await closeLog({ call } as never, row, 0);
	expect(said).toEqual([...Array<string>(3).fill('docker.container.inspect'), 'docker.exec']);
});
