import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import * as m from '#lib/paraglide/messages.js';
// the exchange of a container has its own tests, and watches the new one for three seconds
vi.mock('#lib/server/docker/container-swap.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	swapContainer: (_a: unknown, _old: unknown, create: () => Promise<{ id: string }>) => create()
}));
import { createDatabase, databaseInput, getDatabase } from '#lib/server/databases/rows.js';
import { withDatabase } from '#lib/server/databases/holds.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { database } from '#lib/server/db/schema.js';
import { isOpen } from '#lib/server/notify/events.js';
import { follow, resetJobs } from '#lib/server/platform/jobs.js';
import { answerGuard, handOver, runHere, setGuard, tendGuards } from './guard.js';
import { LEASE_MS, OVER_MS } from './lease.js';

const quiet = () => undefined;
afterEach(resetJobs);

/** The server of a guarded database: its container, the timers it was given and its clock. */
function setup({ ready = [] as string[] } = {}) {
	const db = testDb();
	const { id } = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
	db.update(database).set({ made: true, rewindDays: 7 }).run();
	const s = {
		state: 'running',
		policy: 'unless-stopped',
		now: OVER_MS + 1,
		fences: [] as (number | null)[],
		acts: [] as string[],
		onFence: quiet as () => void
	};
	const row = () => getDatabase(id, db)!;
	const call = vi.fn((op: string, p: Record<string, unknown>) => {
		if (op === 'docker.container.inspect')
			return Promise.resolve({
				...{ state: s.state, health: 'healthy', restartPolicy: s.policy },
				...{ imageId: 'i1', imageEnv: ['PGDATA=/var/lib/postgresql/18/docker', 'PG_MAJOR=18'] },
				mounts: [{ type: 'volume', source: row().volume, destination: '/var/lib/postgresql' }]
			});
		if (op === 'docker.fence') {
			s.fences.push(p.seconds as number | null);
			s.onFence();
		}
		if (op === 'docker.container.create')
			Object.assign(s, { policy: p.restartPolicy, state: 'running' });
		if (op === 'docker.container.action') {
			s.acts.push(p.action as string);
			if (p.action === 'stop') s.state = 'exited';
			if (p.action === 'start') s.state = 'running';
		}
		if (op === 'docker.volumes')
			return Promise.resolve({ volumes: [{ name: row().volume, mountpoint: '/vol' }] });
		if (op === 'docker.exec') return Promise.resolve({ exitCode: 0, bytes: 0 });
		if (op === 'fs.list') return Promise.resolve({ entries: ready.map((name) => ({ name })) });
		return Promise.resolve({ ok: true, id: 'c1' });
	});
	const deps = { db, agent: { call } as never, waitMs: 0, now: () => s.now };
	const on = async () => {
		const { job, token } = setGuard(row(), true, deps);
		await follow(job, quiet);
		s.fences.length = s.acts.length = 0;
		return token!;
	};
	/** Both calls of whoever gives the word. */
	const give = async (token: string) => {
		const { body } = await answerGuard(id, token, undefined, deps);
		return answerGuard(id, token, body.nonce as string, deps);
	};
	return { db, id, s, deps, row, on, give };
}

describe('the word that a guarded database may go on', () => {
	it('sets the timer from when the nonce was given, and takes each nonce once', async () => {
		const g = setup();
		const token = await g.on();
		expect(g.s.policy).toBe('no');
		const first = await answerGuard(g.id, token, undefined, g.deps);
		const nonce = first.body.nonce as string;
		g.s.now += 20_000;
		expect(await answerGuard(g.id, token, nonce, g.deps)).toMatchObject({ status: 200 });
		expect(g.s.fences).toEqual([(LEASE_MS - 20_000) / 1000]);
		expect(g.row().guard).toContain('"armed":true');
		expect(await answerGuard(g.id, token, nonce, g.deps)).toMatchObject({ status: 400 });
		// one that is too old lets nothing go on
		const old = (await answerGuard(g.id, token, undefined, g.deps)).body.nonce as string;
		g.s.now += LEASE_MS;
		expect(await answerGuard(g.id, token, old, g.deps)).toMatchObject({ status: 400 });
		expect(g.s.fences).toHaveLength(1);
	});

	it('takes no other token, and none at all once it is turned off or has moved', async () => {
		const g = setup();
		const token = await g.on();
		expect((await answerGuard(g.id, 'x'.repeat(43), undefined, g.deps)).status).toBe(401);
		expect((await answerGuard('nothing', token, undefined, g.deps)).status).toBe(401);
		g.db.update(database).set({ movedTo: 'b' }).run();
		expect((await answerGuard(g.id, token, undefined, g.deps)).status).toBe(409);
		g.db.update(database).set({ movedTo: null, guard: null }).run();
		expect((await answerGuard(g.id, token, undefined, g.deps)).status).toBe(401);
	});

	it('leaves no timer behind when the guard is turned off at the same moment', async () => {
		const g = setup();
		const token = await g.on();
		g.s.onFence = () => {
			g.s.onFence = quiet;
			g.db.update(database).set({ guard: null }).run();
		};
		expect((await g.give(token)).status).toBe(401);
		expect(g.s.fences.at(-1)).toBeNull();
	});
});

describe('every minute', () => {
	it('starts what may run, stops what may not, and tells of it', async () => {
		const g = setup();
		const token = await g.on();
		const key = `guard:${g.id}`;
		// the first word has not come: nobody can have taken its place
		await tendGuards(g.deps);
		expect(g.s.acts).toEqual([]);
		await g.give(token);
		g.s.state = 'exited';
		await tendGuards(g.deps);
		expect(g.s.acts).toEqual(['start']);
		g.s.now += LEASE_MS;
		await tendGuards(g.deps);
		expect(g.s.acts).toEqual(['start', 'stop']);
		expect(isOpen('db.standby', key, g.db)).toBe(true);
		await tendGuards(g.deps);
		expect(g.s.acts).toEqual(['start', 'stop']);
		await g.give(token);
		await tendGuards(g.deps);
		expect(g.s.acts.at(-1)).toBe('start');
		expect(isOpen('db.standby', key, g.db)).toBe(false);
	});

	it('stops nothing right after the panel began, and starts nothing under other work', async () => {
		const g = setup();
		const token = await g.on();
		await g.give(token);
		g.s.state = 'exited';
		let done = quiet as () => void;
		const held = withDatabase(g.id, () => new Promise<void>((ok) => (done = ok)));
		await tendGuards(g.deps);
		expect(g.s.acts).toEqual([]);
		done();
		await held;
		// a word it does not know of any more may have come before this process began
		g.s.state = 'running';
		await tendGuards({ ...g.deps, now: () => 1000 });
		expect(g.s.acts).toEqual([]);
	});
});

describe('handing over', () => {
	it('ends here once the whole log is packed away, and only then', async () => {
		const g = setup();
		await g.on();
		await follow(handOver(g.row(), 'server-b', { ...g.deps, late: false }), quiet);
		expect(g.row()).toMatchObject({ movedTo: 'server-b', guard: null });
		expect(g.s.state).toBe('exited');
		// asked again, by the same one or another
		await follow(handOver(g.row(), 'server-b', { ...g.deps, late: false }), quiet);
		await expect(
			follow(handOver(g.row(), 'server-c', { ...g.deps, late: false }), quiet)
		).rejects.toThrow(m.standby_error_moved({ server: 'server-b' }));

		const left = setup({ ready: ['000000010000000000000007.ready'] });
		await expect(
			follow(handOver(left.row(), 'server-b', { ...left.deps, late: false }), quiet)
		).rejects.toThrow(m.standby_error_end());
		expect(left.row().movedTo).toBeNull();
		expect(left.s.state).toBe('running');
	});

	it('stops at once when it runs on the other server already, and can be brought back', async () => {
		const g = setup();
		await g.on();
		await follow(handOver(g.row(), 'server-b', { ...g.deps, late: true }), quiet);
		expect(g.row().movedTo).toBe('server-b');
		expect(g.s.fences.at(-1)).toBeNull();
		// nobody guards what another server runs
		await expect(follow(setGuard(g.row(), true, g.deps).job, quiet)).rejects.toThrow(
			m.standby_error_moved({ server: 'server-b' })
		);
		// regression: a job inside one of the same kind was refused, and it never ran here again
		await follow(runHere(g.row(), g.deps), quiet);
		expect(g.row()).toMatchObject({ movedTo: null, guard: null });
		expect(g.s).toMatchObject({ state: 'running', policy: 'unless-stopped' });
	});

	it('asks for the log before it guards', async () => {
		const g = setup();
		g.db.update(database).set({ rewindDays: null }).where(eq(database.id, g.id)).run();
		await expect(follow(setGuard(g.row(), true, g.deps).job, quiet)).rejects.toThrow(
			m.standby_error_no_log()
		);
		expect(g.row().guard).toBeNull();
	});
});
