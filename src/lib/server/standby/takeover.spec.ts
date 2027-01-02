import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { database, dbWitness, notificationEvent, remoteServer } from '#lib/server/db/schema.js';
import { createDatabase, databaseInput } from '#lib/server/databases/rows.js';
import { Declined } from '#lib/server/servers/ask.js';
import { isOpen } from '#lib/server/notify/events.js';
import { jobsEnded } from '#lib/server/platform/jobs-testing.js';
import { follow, resetJobs } from '#lib/server/platform/jobs.js';
import type { Feed } from './feed.js';
import { forgetHeard, giveLease, LEASE_MS, noteHeard, OVER_MS, unheardMs } from './lease.js';
import type { Link } from './link.js';
import {
	addStandby,
	getStandby,
	hasRead,
	ownKind,
	setStandby,
	type StandbyRow,
	tellStanding,
	tendStandbys,
	unfit
} from './standby.js';
import { autoOff, autoOn } from './auto.js';
import { removeStandby, takeOver, tellTaken, tendLeases } from './takeover.js';
import { beginWitness, closeWitness, endWitness, tendWitnesses, watches } from './witness.js';

const quiet = () => undefined;
const SERVER = '00000000-0000-4000-8000-000000000001';
const THIRD = '00000000-0000-4000-8000-000000000002';
const TOKEN = 'T'.repeat(43);
afterEach(resetJobs);

const PIECE = '000000010000000000000003.gz';
const feed = (more: Partial<Feed> = {}): Feed => ({
	...{ arch: process.arch, engine: 'postgres', image: 'postgres:18', volume: 'v1' },
	...{ dbName: 'shop', dbUser: 'shop', memoryMb: null, movedTo: null, movedBy: null },
	...{ busy: false },
	...{ logged: true, running: true, problem: null, base: { id: 1, size: 10 } },
	...{ pieces: [], histories: [], more: false, gap: false },
	...more
});

describe('how far a copy is', () => {
	it('has read a piece once it is behind it, or stands still inside', () => {
		expect(hasRead(PIECE, '0/4000000')).toBe(true);
		expect(hasRead(PIECE, '0/3000000')).toBe(false);
		// the last change ends in the next piece, which is not here
		expect(hasRead(PIECE, '0/3FFFF00')).toBe(false);
		expect(hasRead(PIECE, '0/3FFFF00', '0/3FFFE00')).toBe(false);
		expect(hasRead(PIECE, '0/3FFFF00', '0/3FFFF00')).toBe(true);
		// it never began with it
		expect(hasRead(PIECE, '0/3000000', '0/3000000')).toBe(false);
		// past four gigabytes the first half counts
		expect(hasRead('0000000100000002000000FF.gz', '3/0')).toBe(true);
		expect(hasRead('000000010000000300000000.gz', '2/FF000000')).toBe(false);
	});

	it('cannot follow a database that moved, lost its log or got other data', () => {
		const s = { remoteVolume: 'v1' };
		expect(unfit(s, feed())).toBeNull();
		expect(unfit(s, feed({ movedTo: 'c' }))).toBe(m.standby_error_moved({ server: 'c' }));
		expect(unfit(s, feed({ logged: false }))).toBe(m.standby_error_no_log());
		expect(unfit(s, feed({ volume: 'v2' }))).toBe(m.standby_error_volume());
		expect(unfit(s, feed({ gap: true }))).toBe(m.standby_error_gap());
	});
});

it('runs only the image of PostgreSQL itself, with names of its own kind', () => {
	const of = (more: object) => ownKind({ image: 'postgres:18', dbName: 'a', dbUser: 'b', ...more });
	expect(of({})).toBe(true);
	expect(of({ image: 'postgres:14-alpine' })).toBe(true);
	for (const image of ['evil/postgres:18', 'registry.test/postgres:18', 'postgres', 'postgres:a b'])
		expect(of({ image }), image).toBe(false);
	expect(of({ dbName: '-c x' })).toBe(false);
	expect(of({ dbUser: null })).toBe(false);
});

describe('the word of one server to another', () => {
	const close: (() => void)[] = [];
	afterEach(() => close.splice(0).forEach((end) => end()));
	async function there(answer: (body: { nonce?: string }) => [number, object]) {
		const asked: unknown[] = [];
		const server = createServer((req, res) => {
			let text = '';
			req.on('data', (c) => (text += c));
			req.on('end', () => {
				const body = JSON.parse(text) as { nonce?: string };
				asked.push([req.url, req.headers.authorization, body]);
				const [status, out] = answer(body);
				res.writeHead(status, { 'content-type': 'application/json' });
				res.end(JSON.stringify(out));
			});
		});
		await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
		close.push(() => server.close());
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		return { asked, lease: { id: url, url, remoteId: 'shop', token: TOKEN } };
	}

	it('is given in two calls, and counted as heard from the first', async () => {
		const t = await there((b) => [200, b.nonce ? { ok: true } : { nonce: 'n1' }]);
		expect(await giveLease(t.lease, () => true)).toBe('given');
		const call = (body: object) => ['/hooks/guard/shop', `Bearer ${TOKEN}`, body];
		expect(t.asked).toEqual([call({}), call({ nonce: 'n1' })]);
		expect(unheardMs(t.lease.id)).toBeLessThan(5000);
		// this copy began to take the place meanwhile
		expect(await giveLease(t.lease, () => false)).toBe('given');
		expect(t.asked).toHaveLength(3);
	});

	it('ends with a guard that is gone, and fails when nobody answers', async () => {
		const gone = await there(() => [401, { error: 'unknown' }]);
		expect(await giveLease(gone.lease, () => true)).toBe('gone');
		const bad = await there(() => [502, {}]);
		forgetHeard(bad.lease.id);
		await expect(giveLease(bad.lease, () => true)).rejects.toThrow('502');
		expect(unheardMs(bad.lease.id, LEASE_MS)).toBe(LEASE_MS);
	});
});

describe('the third server', () => {
	it('closes only after a long silence, and then says so for good', async () => {
		const db = testDb();
		const give = vi.fn((l: { id: string }) => {
			noteHeard(l.id);
			return Promise.resolve('given' as const);
		});
		const l = { id: 'aaaaaaaaaa', url: 'http://a.test', remoteId: 'shop', token: TOKEN };
		expect(closeWitness(l.id, db, Infinity)).toBe(false);
		await beginWitness(l, { db, give });
		expect(closeWitness(l.id, db, performance.now() + OVER_MS - 5000)).toBe(false);
		await tendWitnesses({ db, give });
		expect(give).toHaveBeenCalledTimes(2);
		expect(closeWitness(l.id, db, performance.now() + OVER_MS + 5000)).toBe(true);
		// it hears the other one again and gives no word all the same
		await tendWitnesses({ db, give });
		expect(give).toHaveBeenCalledTimes(2);
		noteHeard(`witness:${l.id}`);
		expect(closeWitness(l.id, db)).toBe(true);
		endWitness(l.id, db);
		expect(closeWitness(l.id, db, Infinity)).toBe(false);
	});

	it('forgets a database nobody has heard of for a month', async () => {
		const db = testDb();
		const give = vi.fn(() => Promise.resolve('given' as const));
		const l = { id: 'aaaaaaaaaa', url: 'http://a.test', remoteId: 'shop', token: TOKEN };
		await beginWitness(l, { db, give });
		const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
		db.update(dbWitness)
			.set({ heardAt: days(29) })
			.run();
		await tendWitnesses({ db, give });
		expect(db.select().from(dbWitness).get()!.heardAt! > days(1)).toBe(true);
		db.update(dbWitness)
			.set({ heardAt: days(31) })
			.run();
		await tendWitnesses({ db, give });
		// back after a month: it asks before it forgets, and not only once
		expect(db.select().from(dbWitness).all()).toHaveLength(1);
		db.update(dbWitness)
			.set({ heardAt: days(31) })
			.run();
		give.mockRejectedValue(new Error('no answer'));
		await tendWitnesses({ db, give });
		expect(watches(l.id, db)).toBe(true);
		await tendWitnesses({ db, give, up: () => 2 * 86_400_000 });
		expect(watches(l.id, db)).toBe(false);
	});

	it('does not begin when it cannot reach the database', async () => {
		const db = testDb();
		const l = { id: 'aaaaaaaaaa', url: 'http://a.test', remoteId: 'shop', token: TOKEN };
		await expect(
			beginWitness(l, { db, give: () => Promise.reject(new Error('timeout')) })
		).rejects.toThrow(m.standby_error_unreached());
		expect(closeWitness(l.id, db, Infinity)).toBe(false);
	});
});

/** A server with one copy; the other server, the witness and the container are played. */
function setup(row: Partial<StandbyRow> = {}) {
	const db = testDb();
	for (const [id, name] of [
		[SERVER, 'Server A'],
		[THIRD, 'Server C']
	] as const)
		db.insert(remoteServer)
			.values({
				...{ id, name, url: `http://${id}.test`, keySecret: encryptSecret('k') },
				createdAt: new Date().toISOString()
			})
			.run();
	const { id } = addStandby({ serverId: SERVER, remoteId: 'shop', name: 'Shop' }, db);
	setStandby(db, id, {
		...{ state: 'following', image: 'postgres:18', dbName: 'shop', dbUser: 'shop' },
		...{ remoteVolume: 'v1', syncedAt: new Date().toISOString() },
		...row
	});
	const s = {
		up: true,
		closes: true,
		feed: feed(),
		following: true,
		said: [] as string[],
		dead: false,
		watches: true,
		user: null as string | null,
		refuses: null as Error | null,
		before: null as string | null
	};
	const say = <T>(what: string, answer: T): Promise<T> => {
		s.said.push(what);
		return s.up ? Promise.resolve(answer) : Promise.reject(new Error('no answer'));
	};
	const link: Link = {
		feed: () => say('feed', s.feed),
		base: () => Promise.reject(new Error('unused')),
		piece: () => Promise.reject(new Error('unused')),
		handOver: (_to, { late }) =>
			s.refuses ? Promise.reject(s.refuses) : say(`handOver ${late}`, s.before),
		guard: (on) => say(`guard ${on}`, on ? TOKEN : null)
	};
	const call = vi.fn((op: string, p: Record<string, unknown>, opts?: { onEvent?: Say }) => {
		if (op === 'docker.container.inspect') return Promise.resolve({ state: 'running' });
		if (op === 'fs.list') return Promise.resolve({ entries: [] });
		if (op === 'docker.exec') {
			const cmd = (p.cmd as string[]).join(' ');
			if (/promote/.test(cmd)) {
				s.said.push('promote');
				return Promise.reject(new Error('the trial ends here'));
			}
			if (s.user && !cmd.includes(` ${s.user} `)) return Promise.resolve({ exitCode: 2, bytes: 0 });
			opts?.onEvent?.('log', { stream: 'out', line: `${s.following ? 't' : 'f'}|0/4000000|` });
			return Promise.resolve({ exitCode: 0, bytes: 0 });
		}
		return Promise.resolve({ ok: true });
	});
	const deps = {
		...{ db, agent: { call } as never, waitMs: 0, link: () => link },
		here: () => ({ name: 'server-b', id: 'b' }),
		witness: () => ({
			watches: () => Promise.resolve(s.watches),
			begin: () => say('begin', undefined),
			close: () => {
				s.said.push('close');
				return s.dead ? Promise.reject(new Error('no witness')) : Promise.resolve(s.closes);
			},
			end: () => Promise.resolve(void s.said.push('end'))
		}),
		give: vi.fn((l: { id: string }, may: () => boolean): Promise<'given' | 'gone'> => {
			if (!s.up) return Promise.reject(new Error('no answer'));
			noteHeard(l.id);
			s.said.push(may() ? 'given' : 'kept');
			return Promise.resolve('given');
		})
	};
	const silent = (ms = OVER_MS + 1000) => noteHeard(`copy:${id}`, performance.now() - ms);
	const get = () => getStandby(id, db)!;
	const calls = () => call.mock.calls.map(([op]) => op);
	return { db, id, s, deps, get, silent, calls };
}
type Say = (event: string, data: unknown) => void;
const guarded = { witnessId: THIRD, tokenEnc: encryptSecret(TOKEN) };

describe('taking the place by itself', () => {
	it('needs its own silence and the word of the third server', async () => {
		const t = setup(guarded);
		await tendLeases(t.deps);
		expect(t.s.said).toEqual(['given']);
		t.s.up = false;
		t.s.said = [];
		t.silent(OVER_MS - 5000);
		await tendLeases(t.deps);
		expect(t.s.said).toEqual([]);
		t.silent();
		t.s.closes = false;
		await tendLeases(t.deps);
		expect(t.s.said).toEqual(['close']);
		t.s.dead = true;
		await tendLeases(t.deps);
		expect(t.s.said).not.toContain('promote');
		Object.assign(t.s, { dead: false, closes: true });
		await tendLeases(t.deps);
		await jobsEnded();
		expect(t.s.said.at(-1)).not.toBe('close');
		expect(t.s.said).toContain('promote');
	});

	it('is not done with a copy that was old already', async () => {
		const t = setup({ ...guarded, syncedAt: new Date(Date.now() - 3600_000).toISOString() });
		t.s.up = false;
		t.silent();
		await tendLeases(t.deps);
		expect(t.s.said).toEqual([]);
	});

	// regression: cut by a restart of the panel, it neither gave the word nor took the place
	it('goes on with a taking that the end of the panel cut', async () => {
		const t = setup({ ...guarded, state: 'taking' });
		t.s.up = false;
		t.silent();
		await tendLeases(t.deps);
		await jobsEnded();
		expect(t.deps.give).not.toHaveBeenCalled();
		expect(t.s.said).toContain('promote');
	});

	it('ends when the guard was turned off on the other server', async () => {
		const t = setup(guarded);
		t.deps.give.mockResolvedValueOnce('gone');
		await tendLeases(t.deps);
		expect(t.get()).toMatchObject({ witnessId: null, tokenEnc: null });
		t.s.up = false;
		t.silent();
		await tendLeases(t.deps);
		expect(t.s.said).toEqual([]);
	});

	// regression: a witness that had forgotten the copy was never asked until it was needed
	it('begins anew with a witness that forgot, and tells of one that stays away', async () => {
		const t = setup(guarded);
		t.s.watches = false;
		await tendLeases(t.deps);
		expect(t.s.said).toEqual(['given', 'begin']);
		await tendLeases(t.deps);
		expect(t.s.said).toEqual(['given', 'begin', 'given']);
	});

	it('is turned on with the witness first, and undone when that one cannot', async () => {
		const t = setup();
		await follow(autoOn(t.get(), THIRD, t.deps), quiet);
		expect(t.s.said).toEqual(['guard true', 'begin', 'given']);
		expect(t.get()).toMatchObject({ witnessId: THIRD });
		t.s.said = [];
		await autoOff(t.get(), t.deps);
		expect(t.s.said).toEqual(['guard false', 'end']);
		expect(t.get()).toMatchObject({ witnessId: null, tokenEnc: null });

		const no = setup();
		no.deps.give.mockRejectedValueOnce(new Error('out of reach'));
		await expect(follow(autoOn(no.get(), THIRD, no.deps), quiet)).rejects.toThrow('out of reach');
		expect(no.s.said).toEqual(['guard true', 'begin', 'guard false', 'end']);
		expect(no.get().tokenEnc).toBeNull();
	});
});

describe('taking the place because somebody asks for it', () => {
	const take = async (t: ReturnType<typeof setup>, how: 'asked' | 'down') => {
		await expect(follow(takeOver(t.get(), { name: 'Shop', how }, t.deps), quiet)).rejects.toThrow();
		await jobsEnded();
	};

	it('has the other server stop first, and follows again when that fails', async () => {
		const t = setup();
		t.s.up = false;
		await take(t, 'asked');
		expect(t.s.said).not.toContain('promote');
		// it may have stopped before its answer was lost: only its word brings the copy back
		expect(t.get()).toMatchObject({ state: 'taking' });
		t.s.up = true;
		await tendStandbys(t.deps);
		expect(t.get()).toMatchObject({ state: 'following', error: null });
		t.s.said = [];
		await take(t, 'asked');
		expect(t.s.said.slice(0, 3)).toEqual(['handOver false', 'feed', 'promote']);
	});

	it('believes that the other one is down, unless it is still heard', async () => {
		const plain = setup();
		plain.s.up = false;
		await take(plain, 'down');
		expect(plain.s.said).toContain('promote');

		const heard = setup(guarded);
		heard.silent(1000);
		await take(heard, 'down');
		expect(heard.s.said).not.toContain('promote');
		heard.silent();
		heard.s.closes = false;
		await take(heard, 'down');
		expect(heard.s.said).not.toContain('promote');
		// the third server is out of reach as well: the word of the person counts
		heard.s.dead = true;
		await take(heard, 'down');
		expect(heard.s.said).toContain('promote');
	});
});

/** A copy whose takeover was cut when it was the database `made` already. */
function cut() {
	const t = setup({ state: 'taking' });
	const made = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), t.db);
	t.db
		.update(database)
		.set({ made: true, volume: `atc-standby-${t.id}-data` })
		.run();
	setStandby(t.db, t.id, { databaseId: made.id });
	return { ...t, made };
}

describe('a taking that was cut', () => {
	// regression: asked for again it was done without telling the other server, and both ran
	it('ends with telling the other server when this run did not stop it', async () => {
		const t = cut();
		await follow(takeOver(t.get(), { name: 'Shop', how: 'asked' }, t.deps), quiet);
		expect(t.s.said).not.toContain('handOver false');
		expect(t.get()).toMatchObject({ state: 'telling', databaseId: t.made.id });
		await tellTaken(t.deps);
		expect(t.s.said).toContain('handOver true');
		expect(t.get()).toBeUndefined();
	});

	it('is gone on with by itself, guarded or not', async () => {
		const t = cut();
		await tendLeases(t.deps);
		await jobsEnded();
		expect(t.get()).toMatchObject({ state: 'telling' });
	});

	// regression: it deleted the volume the new database has
	it('is not removed, and never with the data of the new database', async () => {
		const t = cut();
		await expect(removeStandby(t.get(), t.deps)).rejects.toThrow(m.standby_error_finish());
		t.db.delete(database).run();
		await removeStandby(t.get(), t.deps);
		expect(t.get()).toBeUndefined();
		expect(t.calls()).not.toContain('docker.volume.remove');
	});

	// regression: the other server stopped after the answer was given up, and nobody ran it
	it('goes on when the other server ended it for this one after all', async () => {
		const t = setup();
		t.s.feed = feed({ busy: true });
		t.s.refuses = new Error('the connection ended');
		await expect(
			follow(takeOver(t.get(), { name: 'Shop', how: 'asked' }, t.deps), quiet)
		).rejects.toThrow('the connection ended');
		await tendStandbys(t.deps);
		expect(t.get().state).toBe('taking');
		expect(t.get().wanted).toBe('Shop');
		setStandby(t.db, t.id, { state: 'following' });
		expect(t.get().wanted).toBe('Shop');
		t.s.refuses = null;
		t.s.feed = feed({ movedTo: 'server-b', movedBy: 'b' });
		await tendStandbys(t.deps);
		expect(t.get().state).toBe('taking');
		await tendLeases(t.deps);
		await jobsEnded();
		expect(t.s.said).toContain('promote');
	});
});

// regression: the word of the other server alone made a database of the copy
it('takes nothing that nobody here asked for', async () => {
	const t = setup();
	t.s.feed = feed({ movedTo: 'server-b', movedBy: 'b' });
	await tendStandbys(t.deps);
	expect(t.get().state).toBe('broken');
	setStandby(t.db, t.id, { state: 'taking' });
	await tendLeases(t.deps);
	await jobsEnded();
	expect(t.s.said).not.toContain('promote');
});

// regression: renamed on the other server, the copy was asked under its old names for good
it('goes by the new names once the copy has read that far', async () => {
	const t = setup();
	t.s.feed = feed({ dbUser: 'seller' });
	t.s.user = 'shop';
	await tendStandbys(t.deps);
	expect(t.get()).toMatchObject({ dbUser: 'shop', error: null });
	t.s.user = 'seller';
	await tendStandbys(t.deps);
	expect(t.get()).toMatchObject({ dbUser: 'seller', renamed: null, error: null });
});

describe('telling the other server', () => {
	it('says so when it answers and does not stop its own', async () => {
		const t = setup({ state: 'telling' });
		const key = `copy:${t.id}`;
		// not the word of its API: something in front of a panel that is still starting
		t.s.refuses = new Declined(404, 'HTTP 404');
		await tellTaken(t.deps);
		await tellTaken(t.deps);
		expect(isOpen('db.standby', key, t.db)).toBe(false);
		await tellTaken(t.deps);
		expect(isOpen('db.standby', key, t.db)).toBe(true);
		expect(t.get().state).toBe('telling');
		t.s.refuses = new Declined(404, 'database not found');
		await tellTaken(t.deps);
		expect(t.get()).toBeUndefined();
		expect(isOpen('db.standby', key, t.db)).toBe(false);
	});

	it('tells of a third server that had taken it too', async () => {
		const t = setup({ state: 'telling' });
		t.s.before = 'server-c';
		await tellTaken(t.deps);
		expect(t.get()).toBeUndefined();
		expect(JSON.stringify(t.db.select().from(notificationEvent).all())).toContain('server-c');
	});
});

describe('what is told of a copy', () => {
	it('warns once it is late or ended, and ends with the copy', async () => {
		const t = setup({ syncedAt: new Date(Date.now() - 20 * 60_000).toISOString() });
		const key = `copy:${t.id}`;
		tellStanding(t.db, t.id);
		expect(isOpen('db.standby', key, t.db)).toBe(true);
		await tendStandbys(t.deps);
		expect(t.get().error).toBeNull();
		expect(isOpen('db.standby', key, t.db)).toBe(false);
		t.s.feed = feed({ gap: true });
		await tendStandbys(t.deps);
		expect(t.get()).toMatchObject({ state: 'broken', error: m.standby_error_gap() });
		expect(isOpen('db.standby', key, t.db)).toBe(true);
		await removeStandby(t.get(), t.deps);
		expect(getStandby(t.id, t.db)).toBeUndefined();
		expect(isOpen('db.standby', key, t.db)).toBe(false);
	});

	it('keeps a guarded copy while the other server cannot be told, unless it is forgotten', async () => {
		const t = setup(guarded);
		t.s.up = false;
		await expect(removeStandby(t.get(), t.deps)).rejects.toThrow('no answer');
		// from the first try on it takes no place by itself
		expect(t.get()).toMatchObject({ ending: true });
		t.silent();
		await tendLeases(t.deps);
		await jobsEnded();
		expect(t.s.said).not.toContain('promote');
		await removeStandby(t.get(), { ...t.deps, forget: true });
		// regression: the witness went on giving the word for a copy that was gone
		expect(t.s.said).toContain('end');
		expect(getStandby(t.id, t.db)).toBeUndefined();
	});
});
