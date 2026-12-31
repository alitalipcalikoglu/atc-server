import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({ db: null as Db | null, applied: 0 }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<object>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/sites/container-sites.js', async (orig) => ({
	...(await orig<object>()),
	followContainers: () => Promise.resolve(),
	resolveContainerSites: () => Promise.resolve()
}));
vi.mock('#lib/server/platform/room.js', async (orig) => ({
	...(await orig<object>()),
	needRoom: () => Promise.resolve()
}));
vi.mock('#lib/server/caddy/load.js', async (orig) => ({
	...(await orig<object>()),
	applyCaddy: () => Promise.resolve(state.applied++)
}));

import { readConnectionCode } from '#lib/depot.js';
import { stack } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { stackWatch } from '#lib/server/docker/stack-watch.js';
import { openEvents } from '#lib/server/notify/events.js';
import { resetJobs, settled } from '#lib/server/platform/jobs.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { readSiteRules } from '#lib/server/sites/site-rules.js';
import {
	addClient,
	codeOf,
	depotState,
	depotWorkRunning,
	editClient,
	finishDepot,
	FolderRefused,
	installDepot,
	removeClient,
	removeDepot,
	switchDepot
} from './service.js';
import {
	changeClient,
	depotExcludes,
	getClient,
	getDepot,
	listClients,
	saveDepot
} from './store.js';
import { evaluateClients, evaluateDepot, lookAtClients } from './watch.js';

/** Answers like an agent; `fail`: what it refuses. */
function agentOf(fail: (op: string, p: Record<string, unknown>) => boolean = () => false) {
	const calls: { op: string; p: Record<string, unknown> }[] = [];
	const call = (op: string, p: Record<string, unknown>) => {
		calls.push({ op, p });
		if (fail(op, p)) return Promise.reject(new Error(`${op} refused`));
		if (op === 'docker.containers')
			return Promise.resolve({
				containers: ['ofis-server', 'ofis-server-server'].map((service) => ({
					id: `0a1b_${service}`,
					name: `0a1b_atc-depot-${service}-1`,
					composeProject: 'atc-depot',
					labels: { 'com.docker.compose.service': service }
				}))
			});
		if (op === 'fs.list') return Promise.resolve({ entries: [] });
		if (op === 'docker.volume.create')
			return Promise.resolve({ ok: true, name: p.name, mount: '/mnt/yedek' });
		return Promise.resolve({ ok: true });
	};
	const written = (name: string) =>
		calls.filter((c) => c.op === 'fs.write' && String(c.p.path).endsWith(`/${name}`)).at(-1)?.p
			.content as string;
	return { via: { call } as unknown as AgentLike, calls, written };
}
const setup = { folder: '/mnt/yedek', domain: 'yedek.example.test', https: true, dns: false };
const limits = { name: 'Ofis', keepDays: 90, quietDays: 2, maxBytes: 5 * 1024 ** 3 };
const ended = (job: { id: string }) => settled(job.id, 5000);

async function withOffice(a = agentOf()) {
	await ended(await installDepot(setup, state.db!, a.via));
	await ended((await addClient(limits, state.db!, a.via)).job);
	return a;
}

beforeEach(() => {
	state.db = testDb();
	state.applied = 0;
	Object.assign(stackWatch, { ms: 1, healthMs: 1, everyMs: 1 });
});
afterEach(() => resetJobs());

describe('the backup service', () => {
	it('is set up with a site whose visits are not written down, and only once', async () => {
		const a = agentOf();
		const job = await installDepot(setup, state.db!, a.via);
		await expect(installDepot(setup, state.db!, a.via)).rejects.toThrow();
		await ended(job);
		expect(getDepot(state.db!)).toEqual({
			folder: '/mnt/yedek',
			mount: '/mnt/yedek',
			enabled: true
		});
		const [site] = listSites(state.db!);
		expect(site).toMatchObject({ container: 'atc-depot/gateway', containerPort: 8000 });
		expect(readSiteRules(site)?.log).toBe(false);
		await expect(installDepot(setup, state.db!, a.via)).rejects.toThrow();
	});

	it('leaves nothing behind when its file is refused or its name is taken', async () => {
		const a = agentOf((op, p) => op === 'docker.compose' && p.verb === 'config');
		await expect(installDepot(setup, state.db!, a.via)).rejects.toThrow();
		expect(getDepot(state.db!)).toBeUndefined();
		expect(listSites(state.db!)).toEqual([]);
		expect(state.db!.select().from(stack).all()).toEqual([]);

		await ended(await installDepot(setup, state.db!, agentOf().via));
		await ended(removeDepot(false, state.db!, agentOf().via));
		expect(listSites(state.db!)).toEqual([]);
	});

	it('gives a server its folder on the chosen disk before the start, and a code that leads there', async () => {
		const a = await withOffice();
		const made = a.calls.findIndex(
			(c) => c.op === 'docker.volume.create' && c.p.name !== 'atc-depot_trial-0-data'
		);
		expect(a.calls[made].p).toEqual({
			name: 'atc-depot_ofis-data',
			stack: 'atc-depot',
			folder: '/mnt/yedek/atc-depot/ofis',
			mount: '/mnt/yedek'
		});
		expect(a.calls.findLastIndex((c) => c.p.verb === 'up')).toBeGreaterThan(made);
		const code = readConnectionCode(codeOf(getClient('ofis', state.db!)!, state.db!))!;
		expect(code).toMatchObject({ url: 'https://yedek.example.test/ofis/', user: 'ofis' });
		// what the other server signs in with is what this one was started with
		expect(a.written('.env')).toBe(`SECRET_OFIS=${code.secret}\nPASSWORD_OFIS=${code.password}\n`);
		expect(code.secret).not.toBe(code.password);
	});

	it('takes a server out again whose services did not start', async () => {
		await ended(await installDepot(setup, state.db!, agentOf().via));
		const a = agentOf((op) => op === 'docker.volume.create');
		await ended((await addClient(limits, state.db!, a.via)).job);
		expect(listClients(state.db!)).toEqual([]);
	});

	it('touches what runs only when a limit changes, and one change at a time', async () => {
		const a = await withOffice();
		const before = a.calls.length;
		expect(editClient('ofis', { ...limits, name: 'Yeni' }, state.db!, a.via)).toBeNull();
		expect(a.calls).toHaveLength(before);
		const job = editClient('ofis', { ...limits, keepDays: 30 }, state.db!, a.via)!;
		expect(depotWorkRunning()?.id).toBe(job.id);
		expect(() => removeClient('ofis', true, state.db!, a.via)).toThrow();
		await ended(job);
		expect(a.written('compose.yaml')).toContain('KEEP_DAYS: "30"');
	});

	it('deletes the backups only when asked to, and never more than those of the server', async () => {
		const a = await withOffice();
		await ended(removeClient('ofis', false, state.db!, a.via));
		expect(a.calls.filter((c) => c.op === 'fs.delete' && c.p.recursive)).toEqual([]);
		await ended((await addClient(limits, state.db!, a.via)).job);
		await ended(removeDepot(true, state.db!, a.via));
		expect(a.calls.filter((c) => c.op === 'fs.delete').map((c) => c.p.paths)).toContainEqual([
			'/mnt/yedek/atc-depot/ofis'
		]);
		expect(getDepot(state.db!)).toBeUndefined();
	});

	// regression: the record went first; a removal cut half way left backups that were to be deleted,
	// and nothing in the list to try again with
	it('keeps the server in the list until it is gone, and finishes what was cut short', async () => {
		const db = state.db!;
		await withOffice();
		const a = agentOf((op, p) => op === 'fs.delete' && p.recursive === true);
		await ended(removeClient('ofis', true, db, a.via));
		expect(getClient('ofis', db)?.work).toBe('erase');
		expect(a.written('compose.yaml')).not.toContain('ofis');
		// the record may be of an older copy of the panel: a start of the panel deletes no backups
		const b = agentOf();
		let done = false;
		await ended(finishDepot(db, b.via, () => (done = true))!);
		expect(done).toBe(true);
		expect(b.calls.filter((c) => c.op === 'docker.container.action').map((c) => c.p.id)).toEqual([
			'0a1b_ofis-server'
		]);
		expect(b.calls.some((c) => c.op === 'fs.delete' && c.p.recursive)).toBe(false);
		expect(() => editClient('ofis', { ...limits, keepDays: 30 }, db, b.via)).toThrow();
		await ended(removeClient('ofis', true, db, b.via));
		expect(b.calls.filter((c) => c.op === 'fs.delete').map((c) => c.p.paths)).toContainEqual([
			'/mnt/yedek/atc-depot/ofis'
		]);
		expect(listClients(db)).toEqual([]);
		expect(finishDepot(db, b.via)).toBeNull();
	});

	// regression: on the empty folder a disk is mounted at, the backups counted as deleted already
	it('says so when the backups cannot be deleted because their disk is away', async () => {
		const db = state.db!;
		await withOffice();
		const away = agentOf((op) => op === 'docker.volume.create');
		await ended(removeClient('ofis', true, db, away.via));
		expect(getClient('ofis', db)?.work).toBe('erase');
		await ended(removeDepot(true, db, away.via));
		expect(getDepot(db)).toMatchObject({ enabled: true });
		expect(away.calls.some((c) => c.p.verb === 'down')).toBe(false);
	});

	// regression: on a full disk no other server starts, and no room could be made
	it('deletes the backups of a server though the others do not start', async () => {
		const db = state.db!;
		await withOffice();
		const a = agentOf((op, p) => op === 'docker.compose' && p.verb === 'up');
		await ended(removeClient('ofis', true, db, a.via));
		expect(a.calls.some((c) => c.op === 'fs.delete' && c.p.recursive)).toBe(true);
		expect(listClients(db)).toEqual([]);
	});

	it('lets a removal that was cut short only be removed', async () => {
		const db = state.db!;
		await withOffice();
		saveDepot({ ...getDepot(db)!, leaving: true }, db);
		const a = agentOf();
		expect(() => switchDepot(true, db, a.via)).toThrow();
		await expect(addClient(limits, db, a.via)).rejects.toThrow();
		expect(finishDepot(db, a.via)).toBeNull();
		await ended(removeDepot(false, db, a.via));
		expect(getDepot(db)).toBeUndefined();
	});

	it('starts a server whose addition was cut short', async () => {
		const db = state.db!;
		await withOffice();
		expect(getClient('ofis', db)?.work).toBeNull();
		changeClient('ofis', { work: 'start' }, db);
		const a = agentOf();
		await ended(finishDepot(db, a.via)!);
		expect(a.calls.some((c) => c.p.verb === 'up')).toBe(true);
		expect(getClient('ofis', db)?.work).toBeNull();
	});

	// regression: the services had the new time while the page said the old one
	it('starts the services with the old limits again when an edit does not go through', async () => {
		await withOffice();
		let ups = 0;
		const a = agentOf((op, p) => op === 'docker.compose' && p.verb === 'up' && ++ups === 1);
		await ended(editClient('ofis', { ...limits, keepDays: 30 }, state.db!, a.via)!);
		expect(getClient('ofis', state.db!)?.keepDays).toBe(90);
		expect(ups).toBe(2);
		expect(a.written('compose.yaml')).toContain('KEEP_DAYS: "90"');
	});

	// regression: a panel restored on a new server has the record of the service and no folder of it
	it('is started, and taken away, where the folder of its files is missing', async () => {
		const db = state.db!;
		await withOffice();
		const a = agentOf();
		await ended(switchDepot(true, db, a.via));
		const first = (op: string) => a.calls.findIndex((c) => c.op === op);
		expect(first('fs.mkdir')).toBeGreaterThan(-1);
		expect(first('fs.mkdir')).toBeLessThan(first('fs.write'));
		const via = {
			call: (op: string, p: Record<string, unknown>) =>
				op === 'fs.delete'
					? Promise.reject(Object.assign(new Error('no such folder'), { code: 'not_found' }))
					: a.via.call(op as never, p as never)
		} as unknown as AgentLike;
		await ended(removeDepot(false, db, via));
		expect(getDepot(db)).toBeUndefined();
	});

	it('keeps the backups of the others out of those of this server', async () => {
		expect(depotExcludes(state.db!)).toEqual([]);
		await withOffice();
		expect(depotExcludes(state.db!)).toEqual(['/mnt/yedek/atc-depot']);
	});

	// regression: a server of the same name got the folder of the one before it, with its backups
	it('gives a new server of an old name a folder of its own', async () => {
		const a = await withOffice();
		await ended(removeClient('ofis', false, state.db!, a.via));
		const kept = {
			call: (op: string, p: Record<string, unknown>) =>
				op === 'fs.list'
					? Promise.resolve({ entries: [{ name: 'ofis' }] })
					: a.via.call(op as never, p as never)
		} as unknown as AgentLike;
		const { job, user } = await addClient(limits, state.db!, kept);
		await ended(job);
		expect(user).toBe('ofis-2');
	});

	it('makes nothing in a folder the agent refuses', async () => {
		const via = {
			call: (op: string) => Promise.reject(Object.assign(new Error(op), { code: 'forbidden' }))
		} as unknown as AgentLike;
		await expect(installDepot(setup, state.db!, via)).rejects.toThrow(FolderRefused);
		expect(getDepot(state.db!)).toBeUndefined();
		expect(listSites(state.db!)).toEqual([]);
	});

	it('takes no server while it is off', async () => {
		const a = await withOffice();
		await ended(switchDepot(false, state.db!, a.via));
		expect(getDepot(state.db!)?.enabled).toBe(false);
		await expect(addClient(limits, state.db!, a.via)).rejects.toThrow();
	});
});

describe('the watch over it', () => {
	const c = (name: string, status = 'Up 1 hour', running = true) => ({
		composeProject: name,
		status,
		state: running ? ('running' as const) : ('exited' as const)
	});
	it('counts one that is missing as stopped', () => {
		const three = [c('atc-depot'), c('atc-depot'), c('atc-depot')];
		expect(depotState(true, three, 3)).toBe('running');
		expect(depotState(true, three.slice(1), 3)).toBe('stopped');
		expect(depotState(true, [...three.slice(1), c('other')], 3)).toBe('stopped');
		expect(depotState(true, [...three, c('atc-depot', 'Up (unhealthy)')], 3)).toBe('unhealthy');
		expect(depotState(true, null, 3)).toBe('unknown');
	});

	it('tells of a stop at the second look and of its end', () => {
		const db = state.db!;
		const kinds = () => openEvents(db).map((e) => e.kind);
		evaluateDepot('stopped', { db });
		expect(kinds()).toEqual([]);
		evaluateDepot('stopped', { db });
		expect(kinds()).toEqual(['depot.down']);
		evaluateDepot('starting', { db });
		expect(kinds()).toEqual(['depot.down']);
		evaluateDepot('running', { db });
		expect(kinds()).toEqual([]);
		evaluateDepot('stopped', { db });
		evaluateDepot('stopped', { db });
		// regression: switching it off was told of as "running again"
		evaluateDepot('off', { db });
		expect(kinds()).toEqual([]);
	});

	it('tells when backups stop coming and when the space fills up, once it has looked', async () => {
		await withOffice();
		const db = state.db!;
		const kinds = () =>
			openEvents(db)
				.map((e) => e.kind)
				.sort();
		const now = () => new Date(Date.now() + 3 * 86_400_000);
		evaluateClients(listClients(db), { db, now });
		expect(kinds()).toEqual([]);
		const at = new Date(now().getTime() - 3_600_000).toISOString();
		const answers: Record<string, unknown> = {
			'fs.du': { bytes: 4.9 * 1024 ** 3, files: 0 },
			'fs.list': { entries: [{ mtime: at }] }
		};
		const via = { call: (op: string) => Promise.resolve(answers[op]) } as unknown as AgentLike;
		await lookAtClients(db, via);
		evaluateClients(listClients(db), { db, now });
		expect(kinds()).toEqual(['depot.full']);
		changeClient('ofis', { lastBackupAt: null, usedBytes: 0 }, db);
		evaluateClients(listClients(db), { db, now });
		expect(kinds()).toEqual(['depot.quiet']);
		changeClient('ofis', { quietDays: 0 }, db);
		evaluateClients(listClients(db), { db, now });
		expect(kinds()).toEqual([]);
	});
});
