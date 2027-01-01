import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import { setSetting, settingSchemas } from '#lib/server/settings.js';
import { openEvents } from './events.js';
import {
	evaluateAppCrashes,
	evaluateContainerCrashes,
	evaluateContainerHealth,
	UNHEALTHY_LOOKS,
	exitCode,
	forgetCrashes,
	type AppState,
	type ContainerState
} from './crashes.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
let minute = 0;
beforeEach(() => {
	db = testDb();
	forgetCrashes();
	minute = 0;
});
const deps = () => {
	const at = new Date(Date.UTC(2026, 11, 20, 10, minute++));
	return { db, now: () => at };
};
const open = () => openEvents(db).map((e) => `${e.kind} ${e.key}: ${e.title}`);

// a crashing app was told nowhere: the site check, when there was one, said "not responding" at best
describe('apps', () => {
	const look = (status: string | null, restarts: number, id = 'shop') =>
		evaluateAppCrashes([{ id, name: 'Shop', status, restarts } satisfies AppState], deps());

	// regression: an app missing from pm2's list counted as stopped by hand
	it('tells an app the panel started that is no longer in the list, not at the first look', () => {
		const lost = (expected: boolean) =>
			evaluateAppCrashes(
				[{ id: 'shop', name: 'Shop', status: null, restarts: 0, expected } satisfies AppState],
				deps()
			);
		look('online', 0);
		lost(true);
		expect(open()).toEqual([]);
		lost(true);
		expect(open()).toEqual(['app.crashed shop: Shop süreç listesinde yok']);
		// back in the list: closed
		look('online', 0);
		expect(open()).toEqual([]);
		// taken out by the admin, or never started: nothing to tell
		lost(false);
		lost(false);
		expect(open()).toEqual([]);
	});

	it('tells the one pm2 gave up on, until it runs again', () => {
		look('online', 0);
		look('errored', 16);
		expect(open()).toEqual(['app.crashed shop: Shop durdu']);
		// started again by hand: a fresh process with a smaller counter
		look('online', 0);
		for (let i = 0; i < 10; i++) look('online', 0);
		expect(open()).toEqual([]);
	});

	it('tells one that keeps restarting, not a single restart', () => {
		look('online', 4); // what happened before the panel looked is old news
		look('online', 5);
		expect(open()).toEqual([]);
		look('online', 7);
		expect(open()).toEqual(['app.crashed shop: Shop sürekli yeniden başlıyor']);
		// still told until ten quiet minutes passed
		for (let i = 0; i < 8; i++) look('online', 7);
		expect(open()).toHaveLength(1);
		for (let i = 0; i < 3; i++) look('online', 7);
		expect(open()).toEqual([]);
	});

	it('says nothing about an app stopped by hand or removed, and closes what was open', () => {
		look('stopped', 0);
		expect(open()).toEqual([]);
		look('errored', 1);
		look('stopped', 1);
		expect(open()).toEqual([]);
		look('errored', 1);
		evaluateAppCrashes([], deps());
		expect(open()).toEqual([]);
	});

	it('can be turned off, which closes what was open', () => {
		look('errored', 1);
		setSetting('notify_rules', settingSchemas.notify_rules.parse({ notifyCrashes: false }), db);
		look('errored', 1);
		expect(open()).toEqual([]);
	});

	// regression: the restarts of the weeks it was off counted as the last minutes'
	it('does not tell the restarts of the time it was off when it is turned on again', () => {
		const rule = (notifyCrashes: boolean) =>
			setSetting('notify_rules', settingSchemas.notify_rules.parse({ notifyCrashes }), db);
		look('online', 0);
		rule(false);
		look('online', 5);
		rule(true);
		look('online', 5);
		expect(open()).toEqual([]);
	});
});

describe('containers', () => {
	let asked = false;
	let alive: Date | null = null;
	let ended: Date | null = null;
	beforeEach(() => {
		alive = null;
		ended = null;
	});
	const look = (state: string, status: string, memory = false, name = 'web') =>
		evaluateContainerCrashes(
			[{ name, state, status } satisfies ContainerState],
			{
				killedForMemory: () => Promise.resolve(memory),
				stopAsked: () => Promise.resolve(asked),
				endedAt: () => Promise.resolve(ended),
				lastAlive: () => alive
			},
			deps()
		);

	it('reads the exit code from what Docker says', () => {
		expect(exitCode('Exited (1) 3 minutes ago')).toBe(1);
		expect(exitCode('Up 3 minutes')).toBeNull();
	});

	it('tells one that ended by itself with an error, not one that was stopped', async () => {
		await look('running', 'Up 3 hours');
		await look('exited', 'Exited (143) 20 seconds ago');
		await look('running', 'Up 5 seconds');
		await look('exited', 'Exited (0) 20 seconds ago');
		await look('running', 'Up 2 minutes');
		await look('exited', 'Exited (137) 1 second ago');
		expect(open()).toEqual([]);
		await look('running', 'Up 2 minutes');
		await look('exited', 'Exited (1) 1 second ago');
		expect(open()).toEqual(['container.crashed web: web kapsayıcısı durdu']);
		// it stays told while it is down, and is closed once it runs
		await look('exited', 'Exited (1) 1 minute ago');
		expect(open()).toHaveLength(1);
		for (let i = 0; i < 11; i++) await look('running', 'Up 2 minutes');
		expect(open()).toEqual([]);
	});

	it('does not call a container that was told to stop a crash, whatever code it ends with', async () => {
		await look('running', 'Up 2 minutes');
		asked = true;
		await look('exited', 'Exited (1) 1 second ago');
		asked = false;
		expect(open()).toEqual([]);
	});

	it('tells a 137 that came from the memory limit', async () => {
		await look('running', 'Up 2 minutes');
		await look('exited', 'Exited (137) 1 second ago', true);
		expect(openEvents(db)[0].body).toMatch(/Bellek/);
	});

	it('does not bring up one that ended before the panel looked', async () => {
		await look('exited', 'Exited (1) 4 days ago');
		expect(open()).toEqual([]);
	});

	// regression: one that ended while the panel was updated or the server came up was told nowhere
	it('tells one that ended with an error while the panel was not running', async () => {
		alive = new Date('2026-12-20T09:55:00Z');
		ended = new Date('2026-12-20T09:58:00.123456789Z');
		await look('exited', 'Exited (1) 2 minutes ago');
		// Docker may be about to start it again
		expect(open()).toEqual([]);
		await look('exited', 'Exited (1) 3 minutes ago');
		expect(open()).toEqual(['container.crashed web: web kapsayıcısı durdu']);
	});

	it('leaves out what had ended before that, in order, or was started again', async () => {
		alive = new Date('2026-12-20T09:55:00Z');
		ended = new Date('2026-12-06T09:58:00Z');
		for (let i = 0; i < 3; i++) await look('exited', 'Exited (1) 2 weeks ago');
		forgetCrashes();
		ended = new Date('2026-12-20T09:58:00Z');
		for (let i = 0; i < 3; i++) await look('exited', 'Exited (0) 2 minutes ago');
		forgetCrashes();
		await look('exited', 'Exited (1) 2 minutes ago');
		await look('running', 'Up 30 seconds');
		expect(open()).toEqual([]);
	});

	// regression: switched on again weeks later, the rule told the end of back then as a crash
	it('does not tell what ended while the rule was off', async () => {
		const rule = (notifyCrashes: boolean) =>
			setSetting('notify_rules', settingSchemas.notify_rules.parse({ notifyCrashes }), db);
		await look('running', 'Up 2 minutes');
		rule(false);
		await look('exited', 'Exited (1) 1 second ago');
		rule(true);
		await look('exited', 'Exited (1) 2 weeks ago');
		await look('exited', 'Exited (1) 2 weeks ago');
		expect(open()).toEqual([]);
	});

	// regression: the server a backup is tried in starts twice, and was told as one that keeps failing
	it('says nothing of the containers the panel tries a backup in', async () => {
		for (const name of ['atc-trial-589e320e', 'atc-db-shop-restoring'])
			for (const [state, status] of [
				['running', 'Up 2 seconds'],
				['restarting', 'Restarting (1) 1 second ago'],
				['running', 'Up 1 second'],
				['exited', 'Exited (1) 1 second ago']
			])
				await look(state, status, false, name);
		expect(open()).toEqual([]);
	});

	it('tells one that Docker keeps starting, also when every look finds it running', async () => {
		await look('running', 'Up 12 seconds');
		await look('running', 'Up Less than a second');
		await look('restarting', 'Restarting (1) 5 seconds ago');
		expect(open()).toEqual(['container.crashed web: web kapsayıcısı sürekli yeniden başlıyor']);
	});
});

// regression: each app and each container that was well asked the database on its own, every
// minute, whether it had an event to close
describe('what a look costs', () => {
	const asked = (run: () => unknown): number => {
		const prepare = vi.spyOn(db.$client, 'prepare');
		run();
		const n = prepare.mock.calls.length;
		prepare.mockRestore();
		return n;
	};
	const apps = (n: number): AppState[] =>
		Array.from({ length: n }, (_, i) => ({
			id: `a${i}`,
			name: `A${i}`,
			status: 'online',
			restarts: 0
		}));

	it('does not grow with the number of apps that are well', () => {
		evaluateAppCrashes(apps(40), deps());
		const one = asked(() => evaluateAppCrashes(apps(1), deps()));
		const many = asked(() => evaluateAppCrashes(apps(40), deps()));
		expect(many).toBe(one);
	});

	it('still closes the event of the one that is well again', () => {
		const list = apps(3);
		evaluateAppCrashes(list, deps());
		evaluateAppCrashes([{ ...list[1], status: 'errored', restarts: 16 }, list[0], list[2]], deps());
		expect(open()).toEqual(['app.crashed a1: A1 durdu']);
		for (let i = 0; i < 10; i++) evaluateAppCrashes(list, deps());
		expect(open()).toEqual([]);
	});

	it('does not grow with the number of containers that run', async () => {
		const running = (n: number): ContainerState[] =>
			Array.from({ length: n }, (_, i) => ({
				name: `c${i}`,
				state: 'running',
				status: 'Up 2 hours'
			}));
		const no = () => Promise.resolve(false);
		const never = {
			killedForMemory: no,
			stopAsked: no,
			endedAt: () => Promise.resolve(null),
			lastAlive: () => null
		};
		await evaluateContainerCrashes(running(40), never, deps());
		const prepare = vi.spyOn(db.$client, 'prepare');
		await evaluateContainerCrashes(running(1), never, deps());
		const one = prepare.mock.calls.length;
		await evaluateContainerCrashes(running(40), never, deps());
		const many = prepare.mock.calls.length - one;
		prepare.mockRestore();
		expect(many).toBe(one);
	});
});

// regression: a container whose own health check failed went on "running" and nobody was told
describe('containers whose health check fails', () => {
	const c = (status: string, state = 'running', name = 'api'): ContainerState => ({
		name,
		state,
		status
	});
	const look = (...list: ContainerState[]) => evaluateContainerHealth(list, deps());

	it('are told after a few looks in a row, and closed when healthy again', () => {
		for (let i = 1; i < UNHEALTHY_LOOKS; i++) look(c('Up 3 minutes (unhealthy)'));
		expect(open()).toEqual([]);
		look(c('Up 5 minutes (unhealthy)'), c('Up 2 hours (healthy)', 'running', 'db'));
		expect(openEvents(db).map((e) => `${e.kind} ${e.key} ${e.severity}`)).toEqual([
			'container.unhealthy api warning'
		]);
		// after a restart its check has no answer yet: the alert waits for one
		look(c('Up 4 seconds (health: starting)'));
		expect(open()).toHaveLength(1);
		look(c('Up 2 minutes (healthy)'));
		expect(open()).toEqual([]);
	});

	it('start counting again after one good look, and end with the container', () => {
		for (let i = 1; i < UNHEALTHY_LOOKS; i++) look(c('Up 3 minutes (unhealthy)'));
		look(c('Up 4 minutes (healthy)'));
		look(c('Up 5 minutes (unhealthy)'));
		expect(open()).toEqual([]);
		for (let i = 1; i < UNHEALTHY_LOOKS; i++) look(c('Up 9 minutes (unhealthy)'));
		expect(open()).toHaveLength(1);
		// stopped by hand: what its check said is no state of anything
		look(c('Exited (0) 3 seconds ago', 'exited'));
		expect(open()).toEqual([]);
	});

	it('say nothing where the crash notifications are switched off', () => {
		for (let i = 0; i < UNHEALTHY_LOOKS; i++) look(c('Up 3 minutes (unhealthy)'));
		expect(open()).toHaveLength(1);
		setSetting('notify_rules', settingSchemas.notify_rules.parse({ notifyCrashes: false }), db);
		look(c('Up 9 minutes (unhealthy)'));
		expect(open()).toEqual([]);
	});
});
