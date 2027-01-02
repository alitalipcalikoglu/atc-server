// A copy of a PostgreSQL database that follows it and takes its place, on real servers and with the
// timer of systemd that stops a guarded one. Both panels are this process, each with its own
// records; what they say to each other goes by function calls, the word of the guard over HTTP.
// Root only; everything it makes is removed at the end.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	const actual = await importActual<typeof import('#lib/server/config.js')>();
	return { config: configOf(actual.config, state) };
});

import type { AgentLike } from '#lib/server/agent/client.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { destroyDatabase, provisionDatabase } from '#lib/server/databases/containers.js';
import { setRewind } from '#lib/server/databases/rewind.js';
import { rewindFolder } from '#lib/server/databases/rewind-files.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	listDatabases
} from '#lib/server/databases/rows.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { database, remoteServer } from '#lib/server/db/schema.js';
import { follow } from '#lib/server/platform/jobs.js';
import { feedFile, feedOf } from '#lib/server/standby/feed.js';
import { answerGuard, handOver, runHere, setGuard, tendGuards } from '#lib/server/standby/guard.js';
import { noteHeard, OVER_MS } from '#lib/server/standby/lease.js';
import type { Link } from '#lib/server/standby/link.js';
import {
	addStandby,
	asDatabase,
	copyStandby,
	getStandby,
	listStandbys,
	type StandbyRow,
	tendStandbys
} from '#lib/server/standby/standby.js';
import { autoOn } from '#lib/server/standby/auto.js';
import { removeStandby, takeOver, tellTaken, tendLeases } from '#lib/server/standby/takeover.js';
import { beginWitness, closeWitness, endWitness, watches } from '#lib/server/standby/witness.js';
import { checkoutAgent, docker, needs } from './lib.js';
import { sql } from './sql.js';

const ready = process.getuid?.() === 0;
needs(ready, 'database-standby.real: skipped, it needs root');

const PREFIX = 'atc-real-standby';
const SERVER = '00000000-0000-4000-8000-000000000001';
const lines: string[] = [];
const say = (l: string) => void lines.push(l);

describe.skipIf(!ready)('a copy on another server', () => {
	let agent: AgentLike;
	let hooks: Server;
	let reached = true;
	const [there, here, third] = [createDb(':memory:'), createDb(':memory:'), createDb(':memory:')];
	const row = (id: string) => getDatabase(id, there)!;
	const a = () => ({ db: there, agent });
	const link = (s: StandbyRow): Link => {
		const ask = <T>(work: () => Promise<T>): Promise<T> =>
			reached ? work() : Promise.reject(new Error('the other server does not answer'));
		const of = () => row(s.remoteId);
		return {
			feed: (after) => ask(() => feedOf(of(), after, a())),
			base: (base) => ask(() => feedFile(of(), { base }, a())),
			piece: (piece) => ask(() => feedFile(of(), { piece }, a())),
			handOver: ({ name, id }, how) =>
				ask(async () => {
					const { job, before } = handOver(of(), { to: name, by: id, ...how }, a());
					await follow(job, say);
					return before;
				}),
			guard: (on, own) =>
				ask(async () => {
					const { job, token } = setGuard(of(), on, { ...a(), token: own });
					await follow(job, say);
					return token;
				})
		};
	};
	const url = () => `http://127.0.0.1:${(hooks.address() as AddressInfo).port}`;
	const b = () => ({
		db: here,
		agent,
		link,
		waitMs: 500,
		here: () => ({ name: 'server-b', id: 'b' }),
		witness: (s: StandbyRow) => ({
			begin: (l: { remoteId: string; token: string }) =>
				beginWitness({ id: s.id, ...l, url: url() }, { db: third }),
			watches: () => Promise.resolve(watches(s.id, third)),
			// as it would say four minutes later
			close: () => Promise.resolve(closeWitness(s.id, third, performance.now() + OVER_MS)),
			end: () => Promise.resolve(endWitness(s.id, third))
		})
	});
	/** A database that keeps its log, and its copy. */
	const pair = async (name: string, version: string) => {
		const made = createDatabase(
			databaseInput.parse({ name: `${PREFIX} ${name}`, engine: 'postgres', version }),
			there,
			Array.from({ length: 900 }, (_, i) => 5000 + i)
		);
		await follow(provisionDatabase(made, a()), say);
		sql(made, 'create table notes (id int primary key, body text)');
		await follow(setRewind(row(made.id), 7, a()), say);
		sql(row(made.id), "insert into notes values (1, 'çay')");
		const s = addStandby({ serverId: SERVER, remoteId: made.id, name: made.name }, here);
		await follow(copyStandby(s, b()), say);
		expect(getStandby(s.id, here)).toMatchObject({ state: 'following', error: null });
		return { id: made.id, copy: s.id };
	};
	const all = 'select body from notes order by id';
	const inCopy = (id: string, query: string): string => {
		const s = asDatabase(getStandby(id, here)!);
		return docker(
			...['exec', s.containerName, 'psql', '-h', '/var/run/postgresql', '-tA'],
			...['-U', s.dbUser!, '-d', s.dbName!, '-c', query]
		).trim();
	};
	const running = (name: string) =>
		docker('inspect', '-f', '{{.State.Running}}', name).trim() === 'true';
	const sentLog = (id: string) =>
		sql(row(id), 'select pg_switch_wal() is not null').trim() === 't' ? sleep(1500) : null;

	beforeAll(async () => {
		agent = await checkoutAgent();
		state.appKey = Buffer.alloc(32, 5).toString('base64');
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-real-standby-'));
		for (const db of [there, here, third]) runMigrations(db);
		hooks = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', (c: Buffer) => void chunks.push(c));
			req.on('end', () => {
				const said = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { nonce?: string };
				const token = (req.headers.authorization ?? '').replace('Bearer ', '');
				void answerGuard(req.url!.split('/').at(-1)!, token, said.nonce, a()).then((r) => {
					res.writeHead(r.status, { 'content-type': 'application/json' });
					res.end(JSON.stringify(r.body));
				});
			});
		});
		await new Promise<void>((done) => hooks.listen(0, '127.0.0.1', done));
		here
			.insert(remoteServer)
			.values({
				id: SERVER,
				name: 'Server A',
				url: url(),
				keySecret: encryptSecret('x'),
				createdAt: new Date().toISOString()
			})
			.run();
	});
	afterEach((t) => {
		if (t.task.result?.state === 'fail') console.error(lines.join('\n'));
		lines.length = 0;
	});
	afterAll(async () => {
		reached = true;
		for (const s of listStandbys(here)) await removeStandby(s, { ...b(), forget: true });
		for (const db of [there, here])
			for (const d of listDatabases(db)) {
				await destroyDatabase(
					{ ...d, rewindDays: 1 },
					{ removeVolume: true, forget: true },
					db,
					agent
				);
				rmSync(rewindFolder(d.id), { recursive: true, force: true });
			}
		hooks.close();
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	it.each(['18', '14-alpine'])(
		'postgres %s: follows, and takes the place with nothing lost',
		async (version) => {
			const { id, copy } = await pair(`a ${version}`, version);
			expect(() => inCopy(copy, "insert into notes values (9, 'x')")).toThrow(/read-only/);

			sql(row(id), "insert into notes values (2, 'kahve')");
			await sentLog(id);
			await tendStandbys(b());
			await vi.waitFor(() => expect(inCopy(copy, all)).toBe('çay\nkahve'), 20_000);
			expect(getStandby(copy, here)).toMatchObject({ state: 'following', error: null });

			// renamed there: the copy goes by the new names once it has read that far
			const old = row(id);
			sql(old, 'create role helper superuser login');
			there.update(database).set({ dbName: 'stock' }).where(eq(database.id, id)).run();
			docker(
				...['exec', old.containerName, 'psql', '-h', '/var/run/postgresql', '-U', 'helper'],
				...['-d', 'postgres', '-c', `alter database "${old.dbName}" rename to stock`]
			);
			await sentLog(id);
			await tendStandbys(b());
			await vi.waitFor(async () => {
				await tendStandbys(b());
				expect(getStandby(copy, here)).toMatchObject({ dbName: 'stock', renamed: null });
			}, 30_000);

			// written and in no piece of the log yet
			sql(row(id), "insert into notes values (3, 'su')");
			const took = (await follow(
				takeOver(getStandby(copy, here)!, { name: `${PREFIX} b ${version}`, how: 'asked' }, b()),
				say
			)) as { id: string };
			const now = getDatabase(took.id, here)!;
			expect(sql(now, all)).toBe('çay\nkahve\nsu');
			sql(now, "insert into notes values (4, 'süt')");
			expect(now.passwordEnc).not.toBe(row(id).passwordEnc);
			expect(getStandby(copy, here)).toBeUndefined();
			expect(existsSync(`/var/lib/atc-rewind/.standby/${copy}`)).toBe(false);
			// the one before is stopped for good, with its data
			expect(row(id).movedTo).toBe('server-b');
			expect(running(row(id).containerName)).toBe(false);
			await follow(runHere(row(id), a()), say);
			expect(row(id).movedTo).toBeNull();
			expect(sql(row(id), all)).toBe('çay\nkahve\nsu');
		},
		600_000
	);

	it('takes the place by itself, and the other one stops', async () => {
		const { id, copy } = await pair('auto', '18-alpine');
		const name = row(id).containerName;
		const policy = () => docker('inspect', '-f', '{{.HostConfig.RestartPolicy.Name}}', name).trim();
		await follow(autoOn(getStandby(copy, here)!, SERVER, b()), say);
		expect(getStandby(copy, here)).toMatchObject({ witnessId: SERVER });
		expect(policy()).toBe('no');
		const timers = () =>
			execFileSync('systemctl', ['list-timers', '--no-legend', `atc-fence-${name}-*`]).toString();
		expect(timers()).toContain(`atc-fence-${name}`);
		await tendLeases(b());
		expect(timers().trim().split('\n')).toHaveLength(1);
		expect(row(id).guard).toContain('"armed":true');

		// the timer stops it when no word comes, whatever the panel does
		await agent.call('docker.fence', { name, seconds: 3 }, { timeoutMs: 30_000 });
		await vi.waitFor(() => expect(running(name)).toBe(false), { timeout: 60_000, interval: 500 });
		// the word is still good: the panel starts it again
		await tendGuards(a());
		expect(running(name)).toBe(true);

		sql(row(id), "insert into notes values (2, 'kahve')");
		await sentLog(id);
		await tendStandbys(b());

		// out of reach, but not for long enough
		reached = false;
		hooks.close();
		hooks.closeAllConnections();
		await tendLeases(b());
		expect(getStandby(copy, here)!.state).toBe('following');
		noteHeard(`copy:${copy}`, performance.now() - OVER_MS - 1000);
		await tendLeases(b());
		await vi.waitFor(() => expect(getStandby(copy, here)!.state).toBe('telling'), {
			timeout: 120_000,
			interval: 500
		});
		const s = getStandby(copy, here)!;
		expect(s).toMatchObject({ state: 'telling', error: null, witnessId: null });
		const now = getDatabase(s.databaseId!, here)!;
		expect(sql(now, all)).toBe('çay\nkahve');

		// it is back, and learns of it
		reached = true;
		await tellTaken(b());
		expect(row(id)).toMatchObject({ movedTo: 'server-b', guard: null });
		expect(running(name)).toBe(false);
		expect(timers().trim()).toBe('');
		expect(getStandby(copy, here)).toBeUndefined();
		// whatever brings it up there, it does not stay
		docker('start', name);
		await tendGuards(a());
		expect(running(name)).toBe(false);
	}, 600_000);

	it('says what ended the following, and goes without a trace', async () => {
		const { id, copy } = await pair('ends', '18-alpine');
		await follow(setRewind(row(id), null, a()), say);
		await tendStandbys(b());
		expect(getStandby(copy, here)).toMatchObject({ state: 'broken' });
		const s = getStandby(copy, here)!;
		await removeStandby(s, b());
		expect(docker('ps', '-a', '--format', '{{.Names}}')).not.toContain(copy);
		expect(docker('volume', 'ls', '--format', '{{.Name}}')).not.toContain(copy);
	}, 600_000);
});
