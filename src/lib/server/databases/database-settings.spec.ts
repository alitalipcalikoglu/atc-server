import * as m from '#lib/paraglide/messages.js';
import { describe, expect, it, vi } from 'vitest';
import { ENGINE_IDS, nameProblem, suggestedDbMemoryMb } from '#lib/databases.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	listDatabases,
	secretsOf,
	busyDbPorts
} from '#lib/server/databases/rows.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { provisionDatabase } from '#lib/server/databases/containers.js';
import {
	updateDatabase,
	applyPatch,
	rotatePassword,
	settleOnceUp,
	settlePendingDatabases
} from '#lib/server/databases/changes.js';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { database as databaseTable } from '#lib/server/db/schema.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('database settings patch', () => {
	const row = {
		id: 'shop',
		name: 'Shop',
		engine: 'postgres' as const,
		image: 'postgres:18',
		containerName: 'atc-db-shop',
		volume: 'atc-db-shop-data',
		port: 5433,
		dbName: 'shop',
		dbUser: 'shop',
		passwordEnc: 'x',
		rootPasswordEnc: null,
		pending: null,
		guard: null,
		movedTo: null,
		movedBy: null,
		rewindDays: null,
		memoryMb: null,
		replicaSet: false,
		made: true,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z'
	};
	it('tells a label-only change from one that rebuilds the container', () => {
		const label = applyPatch(row, { name: 'Store', expose: true }, [5433]);
		expect(label).toMatchObject({ renames: false, rebuild: false });
		expect(label.next.name).toBe('Store');
		const closed = applyPatch(row, { name: 'Shop', expose: false }, [5433]);
		expect(closed).toMatchObject({ renames: false, rebuild: true });
		expect(closed.next.port).toBeNull();
		const reopened = applyPatch({ ...row, port: null }, { name: 'Shop', expose: true }, [5433]);
		expect(reopened.next.port).not.toBeNull();
		expect(reopened.next.port).not.toBe(5433);
		const renamed = applyPatch(row, { name: 'Shop', dbUser: 'owner', expose: true }, [5433]);
		expect(renamed).toMatchObject({ renames: true, rebuild: true });
		expect(renamed.next.dbUser).toBe('owner');
	});
	it('makes a new MongoDB a replica set of one and leaves an older one as it is', () => {
		const old = { ...row, engine: 'mongodb' as const };
		// a change that says nothing of it does not turn it on: the apps' addresses would break
		expect(applyPatch(old, { name: 'Store', expose: true }, []).rebuild).toBe(false);
		const turned = applyPatch(old, { name: 'Shop', expose: true, replicaSet: true }, []);
		expect(turned).toMatchObject({ renames: false, rebuild: true });
		const of = (r: Parameters<typeof applyPatch>[0]) =>
			engineOf(r).container(r, { password: 'x', rootPassword: null });
		expect(of(old).cmd).toBeUndefined();
		expect(of(turned.next).cmd?.at(-1)).toContain('--replSet rs0');
		// healthy only once it takes writes
		expect(of(turned.next).healthcheck.test.at(-1)).toContain('/data/configdb/ready');
		expect(of(old).healthcheck.test.at(-1)).not.toContain('ready');
		const made = createDatabase(
			databaseInput.parse({ name: 'Docs', engine: 'mongodb', expose: false }),
			testDb()
		);
		expect(made.replicaSet).toBe(true);
	});
	it('sets the new password as the user itself on postgres, as root on mariadb, and not at all on redis', () => {
		const pg = engineOf(row).setPassword(row, { password: 'old', rootPassword: null }, 'new');
		expect(pg).toHaveLength(1);
		expect(pg[0]?.cmd.at(-1)).toBe(`ALTER ROLE "shop" PASSWORD 'new'`);
		expect(pg[0]?.env).toEqual(['PGPASSWORD=old']);
		const maria = engineOf({ engine: 'mariadb' }).setPassword(
			{ dbName: 'app', dbUser: 'app' },
			{ password: 'old', rootPassword: 'root' },
			'new'
		);
		expect(maria[0]?.cmd.at(-1)).toBe(`ALTER USER 'app'@'%' IDENTIFIED BY 'new'`);
		expect(maria[0]?.env).toEqual(['MYSQL_PWD=root']);
		expect(
			engineOf({ engine: 'redis' }).setPassword(
				{ dbName: null, dbUser: null },
				{ password: 'old', rootPassword: null },
				'new'
			)
		).toEqual([]);
	});
	it('renames the postgres role through a temporary superuser and the database after it', () => {
		const steps = engineOf(row).rename(
			row,
			{ dbName: 'store', dbUser: 'owner' },
			{ password: 'pw', rootPassword: null },
			'tmp'
		);
		expect(steps.map((s) => s.label)).toEqual([
			'create temporary role',
			'rename role shop → owner',
			'drop temporary role',
			'disconnect sessions of shop',
			'rename database shop → store'
		]);
		expect(steps[1].cmd.join(' ')).toContain('ALTER ROLE "shop" RENAME TO "owner"');
		expect(steps[1].env).toEqual(['PGPASSWORD=tmp']);
		expect(steps[4].cmd.join(' ')).toContain('ALTER DATABASE "shop" RENAME TO "store"');
		expect(steps[4].cmd).toContain('owner');
		// regression: a second try stopped at the role the first had left and at the user
		// that was renamed already. Every step can be run again.
		expect(steps[0].cmd.join(' ')).toContain('DROP ROLE IF EXISTS atc_rename');
		expect(steps[0].cmd).toContain('shop');
		expect(steps[0].or?.cmd).toContain('owner');
		expect(steps[1].cmd.join(' ')).toContain(
			"IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shop')"
		);
		expect(steps[2].cmd).toContain('DROP ROLE IF EXISTS atc_rename');
		expect(steps[4].cmd.join(' ')).toContain(
			"IF EXISTS (SELECT 1 FROM pg_database WHERE datname = 'shop')"
		);
		const maria = engineOf({ engine: 'mariadb' }).rename(
			{ dbName: 'app', dbUser: 'app' },
			{ dbName: 'app', dbUser: 'owner' },
			{ password: 'pw', rootPassword: 'root' },
			'tmp'
		);
		expect(maria).toHaveLength(1);
		expect(maria[0].cmd.join(' ')).toContain("RENAME USER 'app'@'%' TO 'owner'@'%'");
		expect(maria[0].cmd.join(' ')).toContain("WHERE User='app' AND Host='%'");
		expect(maria[0].env).toEqual(['MYSQL_PWD=root']);
	});
});

// regression: the names and the password changed on the server first and in the record after;
// a failure between the two left the record with what the server no longer took, a temporary
// superuser behind, and a second try that could not sign in
describe('a change of names or of the password that is cut', () => {
	/** A PostgreSQL that keeps what the commands do to it; the `fail`-th command is refused. */
	function server(row: { dbUser: string | null; dbName: string | null }, password: string) {
		const state = { user: row.dbUser!, name: row.dbName!, password, temp: false, runs: 0 };
		const control = { fail: 0, after: false, state: 'exited' };
		/** The sign-in an app would make; the rest is a step of the change. */
		const signsIn = (cmd: string[]) => cmd[3] === 'test';
		const arg = (cmd: string[], flag: string) => cmd[cmd.indexOf(flag) + 1];
		const exec = (cmd: string[], env: string[]): number => {
			const sql = cmd.filter((_, i) => cmd[i - 1] === '-c' || cmd[i - 1] === '-tAc').join('; ');
			const as = arg(cmd, '-U');
			const given = env.find((e) => e.startsWith('PGPASSWORD='))?.slice(11);
			// over TCP the password counts; on the local socket any role that exists gets in
			if (signsIn(cmd))
				return cmd[4] === state.user && cmd[5] === state.name && given === state.password ? 0 : 2;
			if (as !== state.user && !(as === 'atc_rename' && state.temp)) return 2;
			if (sql.includes('CREATE ROLE atc_rename')) state.temp = true;
			const role = /rolname = '(\w+)'\) THEN ALTER ROLE "\w+" RENAME TO "(\w+)"/.exec(sql);
			if (role && state.user === role[1]) state.user = role[2];
			const base = /datname = '(\w+)'\) THEN ALTER DATABASE "\w+" RENAME TO "(\w+)"/.exec(sql);
			if (base && state.name === base[1]) state.name = base[2];
			if (/^DROP ROLE IF EXISTS atc_rename$/.test(sql)) state.temp = false;
			const pw = /ALTER ROLE "\w+" PASSWORD '([^']+)'/.exec(sql);
			if (pw) state.password = pw[1];
			return 0;
		};
		const agent = {
			call: (op: string, params: { cmd: string[]; env: string[] }) => {
				const env = ['PG_MAJOR=16', 'PGDATA=/var/lib/postgresql/data'];
				if (op === 'docker.image.config') return Promise.resolve({ env });
				// a container that ended with success is not watched for three seconds
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: control.state, exitCode: 0, imageEnv: env, mounts: [] });
				if (op !== 'docker.exec') return Promise.resolve({ id: 'x' });
				// asking whether a sign-in works is no step of the change
				if (!signsIn(params.cmd) && ++state.runs === control.fail) {
					// refused, or done and the answer lost (the command ran out of time)
					if (control.after) exec(params.cmd, params.env);
					return control.after
						? Promise.reject(new Error('timed out'))
						: Promise.resolve({ exitCode: 1 });
				}
				return Promise.resolve({ exitCode: exec(params.cmd, params.env) });
			}
		} as never;
		return { state, control, agent };
	}
	const done = (job: { status: string }) =>
		vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });

	it('whichever step of a rename fails, the record says what the server has and a second try works', async () => {
		for (const after of [false, true])
			for (let fail = 1; fail <= 5; fail++) {
				const db = testDb();
				const row = createDatabase(
					databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
					db
				);
				const pg = server(row, secretsOf(row).password);
				Object.assign(pg.control, { fail, after });
				const patch = { name: 'Shop', dbName: 'store', dbUser: 'owner', expose: false };
				const first = updateDatabase(row, patch, { db, agent: pg.agent });
				await done(first);
				const where = `step ${fail}${after ? ', answer lost' : ''}`;
				expect(first.status, where).toBe('failed');
				const now = getDatabase(row.id, db)!;
				expect([now.dbUser, now.dbName], where).toEqual([pg.state.user, pg.state.name]);
				expect(now.pending, where).toBeNull();
				expect(pg.state.temp, where).toBe(false);
				resetJobs();

				pg.control.fail = 0;
				const second = updateDatabase(now, patch, { db, agent: pg.agent });
				await done(second);
				expect(second.error, where).toBeNull();
				expect(pg.state, where).toMatchObject({ user: 'owner', name: 'store', temp: false });
				expect(getDatabase(row.id, db), where).toMatchObject({
					dbUser: 'owner',
					dbName: 'store',
					pending: null
				});
				resetJobs();
			}
	});

	it('a new password is in the record before the database has it, and the one that works stays', async () => {
		for (const after of [false, true]) {
			const db = testDb();
			const row = createDatabase(
				databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
				db
			);
			const old = secretsOf(row).password;
			const pg = server(row, old);
			// a stopped one is refused before anything: nothing could tell which password it has
			const stopped = rotatePassword(row, { db, agent: pg.agent });
			await done(stopped);
			expect(stopped.error).toContain(m.db_error_password_stopped());
			expect(pg.state.runs).toBe(0);
			expect(getDatabase(row.id, db)!.pending).toBeNull();
			resetJobs();
			Object.assign(pg.control, { fail: 1, after, state: 'running' });
			const job = rotatePassword(row, { db, agent: pg.agent });
			await done(job);
			expect(job.status).toBe('failed');
			const now = getDatabase(row.id, db)!;
			// refused: the old one; done with the answer lost: the new one, which nobody else knew
			expect(secretsOf(now).password).toBe(pg.state.password);
			expect(pg.state.password === old).toBe(!after);
			expect(now.pending).toBeNull();
			resetJobs();
		}
	});

	it('the start of the panel settles a change its end had cut', async () => {
		const db = testDb();
		const row = createDatabase(
			databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
			db
		);
		const pg = server(row, secretsOf(row).password);
		// the panel ended right after the database took the new password: the record still has the
		// old one, and the new one only as what the change was turning it into
		pg.state.password = 'the-new-one';
		const cut = { pending: JSON.stringify({ passwordEnc: encryptSecret('the-new-one') }) };
		db.update(databaseTable).set(cut).run();
		expect(secretsOf(getDatabase(row.id, db)!).password).not.toBe(pg.state.password);
		expect(await settlePendingDatabases({ db, agent: pg.agent })).toBe(1);
		const now = getDatabase(row.id, db)!;
		expect(secretsOf(now).password).toBe(pg.state.password);
		expect(now.pending).toBeNull();
		// a database that answers to neither keeps the question open
		db.update(databaseTable).set({ pending: cut.pending }).run();
		pg.state.user = 'somebody_else';
		expect(await settlePendingDatabases({ db, agent: pg.agent })).toBe(0);
		expect(getDatabase(row.id, db)!.pending).toBe(cut.pending);
		// regression: it was asked again at the panel's next start only. Started by
		// hand it answers after a while
		setTimeout(() => (pg.state.user = row.dbUser!), 30);
		await settleOnceUp(row.id, { db, agent: pg.agent, pauseMs: 10, tries: 100 });
		expect(getDatabase(row.id, db)!.pending).toBeNull();
		expect(secretsOf(getDatabase(row.id, db)!).password).toBe(pg.state.password);
	});
});

// regression: the port came from the panel's own records alone
describe('the port of a database', () => {
	it('skips the ports something else on the server listens on', async () => {
		const db = testDb();
		const listening = (port: number) => Promise.resolve(port === 5000 || port === 5001);
		const busy = await busyDbPorts([], listening);
		expect(busy).toEqual([5000, 5001]);
		const first = createDatabase(
			databaseInput.parse({ name: 'One', engine: 'postgres' }),
			db,
			busy
		);
		expect(first.port).toBe(5002);
		// with 5002 recorded the look goes on from there
		expect(await busyDbPorts([5002], (p) => Promise.resolve(p <= 5001))).toEqual([5000, 5001]);
		expect(await busyDbPorts([5002], () => Promise.resolve(false))).toEqual([]);
	});

	it("is the record's from the start of the change that gives it, and is given back when that fails", async () => {
		const db = testDb();
		const hidden = createDatabase(
			databaseInput.parse({ name: 'Hidden', engine: 'postgres', expose: false }),
			db
		);
		let refuse = true;
		const agent = {
			call: (op: string) => {
				const env = ['PG_MAJOR=16', 'PGDATA=/var/lib/postgresql/data'];
				if (op === 'docker.image.config') return Promise.resolve({ env });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: 'exited', exitCode: 0, imageEnv: env, mounts: [] });
				if (op === 'docker.container.create' && refuse)
					return Promise.reject(new Error('port is already allocated'));
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const patch = { name: 'Hidden', expose: true };
		const job = updateDatabase(hidden, patch, { db, agent, busy: [5000] });
		// at once, before the job has done anything: a database made now gets another port
		expect(getDatabase(hidden.id, db)!.port).toBe(5001);
		const other = createDatabase(
			databaseInput.parse({ name: 'Other', engine: 'postgres' }),
			db,
			[5000]
		);
		expect(other.port).toBe(5002);
		await vi.waitFor(() => expect(job.status).toBe('failed'), { timeout: 10_000 });
		expect(getDatabase(hidden.id, db)!.port).toBeNull();
		resetJobs();
		refuse = false;
		const again = updateDatabase(getDatabase(hidden.id, db)!, patch, { db, agent, busy: [5000] });
		await vi.waitFor(() => expect(again.status).toBe('ok'), { timeout: 10_000 });
		expect(getDatabase(hidden.id, db)!.port).toBe(5001);
	});

	it("a new database whose port is somebody else's after all is made on the next one", async () => {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		expect(row.port).toBe(5000);
		const ports: unknown[] = [];
		const agent = {
			call: (op: string, params: { ports?: { host: number }[] }) => {
				if (op === 'docker.image.config')
					return Promise.resolve({ env: ['PG_MAJOR=18', 'PGDATA=/var/lib/postgresql/18/docker'] });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: 'running', health: 'healthy' });
				if (op === 'docker.volumes') return Promise.resolve({ volumes: [] });
				if (op !== 'docker.container.create') return Promise.resolve({ id: 'x', exitCode: 0 });
				ports.push(params.ports?.[0]?.host);
				return ports.length === 1
					? Promise.reject(new Error('Bind for 127.0.0.1:5000 failed: port is already allocated'))
					: Promise.resolve({ id: 'c1' });
			}
		} as never;
		const job = provisionDatabase(row, { db, agent, pulled: true, waitMs: 1 });
		await vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });
		expect(job.error).toBeNull();
		// the next one nothing on this machine listens on
		expect(ports).toEqual([5000, expect.any(Number)]);
		expect(ports[1]).toBeGreaterThan(5000);
		expect(getDatabase(row.id, db)!.port).toBe(ports[1]);
		expect(job.lines.join('\n')).toContain('port 5000 is in use');
	});
});

// regression: a container made by hand could be given a memory limit, the panel's own
// databases could not, and a key/value store had no mark below it
describe('the memory limit of a database', () => {
	const limited = { engine: 'valkey', dbName: null, dbUser: null, memoryMb: 512 } as const;
	it('is asked of the container, and a key/value store stops taking writes below it', async () => {
		expect(
			engineOf(limited).container(limited, { password: 'x', rootPassword: null }).cmd?.[2]
		).toContain('--maxmemory 384mb --maxmemory-policy noeviction <<EOF');
		// one without a limit is made as before
		const free = engineOf(limited).container(
			{ ...limited, memoryMb: null },
			{ password: 'x', rootPassword: null }
		);
		expect(free.cmd?.[2]).not.toContain('--maxmemory');

		const db = testDb();
		const row = createDatabase(
			databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
			db
		);
		expect(row.memoryMb).toBeNull();
		const made: Record<string, unknown>[] = [];
		const agent = {
			call: (op: string, params: Record<string, unknown>) => {
				const env = ['PG_MAJOR=16', 'PGDATA=/var/lib/postgresql/data'];
				if (op === 'docker.image.config') return Promise.resolve({ env });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: 'exited', exitCode: 0, imageEnv: env, mounts: [] });
				if (op === 'docker.container.create') made.push(params);
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const run = async (patch: Parameters<typeof updateDatabase>[1]) => {
			const job = updateDatabase(getDatabase(row.id, db)!, patch, { db, agent });
			await vi.waitFor(() => expect(job.status).toBe('ok'), { timeout: 10_000 });
			resetJobs();
		};
		// a limit is a reason to make the container again, and is kept in the record
		expect(applyPatch(row, { name: 'Shop', expose: false, memoryMb: 512 }, []).rebuild).toBe(true);
		await run({ name: 'Shop', expose: false, memoryMb: 512 });
		expect(made.at(-1)).toMatchObject({ memoryBytes: 512 * 1024 ** 2 });
		expect(getDatabase(row.id, db)!.memoryMb).toBe(512);
		// a later change of something else keeps it
		await run({ name: 'Shop', expose: true });
		expect(made.at(-1)).toMatchObject({ memoryBytes: 512 * 1024 ** 2 });
		// and it can be taken off again
		await run({ name: 'Shop', expose: true, memoryMb: null });
		expect(made.at(-1)).not.toHaveProperty('memoryBytes');
		expect(getDatabase(row.id, db)!.memoryMb).toBeNull();
	});

	it('is offered from the memory of the server', () => {
		expect(suggestedDbMemoryMb(1024 ** 3)).toBe(256);
		expect(suggestedDbMemoryMb(8 * 1024 ** 3)).toBe(2048);
		expect(suggestedDbMemoryMb(7.7 * 1024 ** 3)).toBe(2048);
		expect(suggestedDbMemoryMb(64 * 1024 ** 3)).toBe(16384);
	});
});

// regression: a MariaDB called "MySQL" got the server's own schema as the app's database
describe('names the database server keeps for itself', () => {
	it('are refused when they are typed, and not made from the label', () => {
		const typed = (engine: string, over: object) =>
			databaseInput.safeParse({ name: 'x', engine, ...over }).success;
		expect(typed('mariadb', { dbName: 'mysql' })).toBe(false);
		expect(typed('mariadb', { dbUser: 'root' })).toBe(false);
		expect(typed('postgres', { dbUser: 'pg_admin' })).toBe(false);
		expect(typed('postgres', { dbName: 'template1' })).toBe(false);
		expect(typed('postgres', { dbName: 'mysql', dbUser: 'root' })).toBe(true);
		const db = testDb();
		const made = createDatabase(databaseInput.parse({ name: 'MySQL', engine: 'mariadb' }), db);
		expect(made).toMatchObject({ id: 'mysql', dbName: 'db_mysql', dbUser: 'db_mysql' });
	});

	// regression: "PG Test" and a long label gave names the server refuses, one that begins with a
	// digit a name the settings form refused ever after
	it.each(ENGINE_IDS)('gives %s names it takes, whatever the label', (engine) => {
		const db = testDb();
		for (const name of [
			'PG Test',
			'2024 Arşiv',
			'MySQL',
			'Root',
			'…',
			'ş'.repeat(80),
			'ş'.repeat(80)
		]) {
			const row = createDatabase(databaseInput.parse({ name, engine, expose: false }), db);
			// the name of a container is looked up as one label of an address
			expect(row.containerName.length).toBeLessThanOrEqual(63);
			for (const field of ['dbName', 'dbUser'] as const)
				if (row[field] !== null)
					expect([name, row[field], nameProblem(engine, field, row[field])]).toEqual([
						name,
						row[field],
						null
					]);
		}
		expect(new Set(listDatabases(db).map((r) => r.id)).size).toBe(7);
	});
	it('takes no longer user name than MySQL does', () => {
		expect(nameProblem('mysql', 'dbUser', 'a'.repeat(33))).toBe('long');
		expect(nameProblem('mysql', 'dbName', 'a'.repeat(63))).toBeNull();
		expect(nameProblem('mariadb', 'dbUser', 'a'.repeat(33))).toBeNull();
	});
});
