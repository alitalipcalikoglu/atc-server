import { describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() =>
	vi.fn(() => Promise.resolve<unknown>({ usage: { rssBytes: 50_000_000, cpuPct: 0.4 } }))
);
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call } }));
vi.mock('#lib/shared/node/self-usage.js', () => ({
	selfUsage: () => ({ rssBytes: 60_000_000, cpuPct: 1.5 })
}));

import { selfSample } from '#lib/server/db/schema.js';
import { openAlertCount } from '#lib/server/notify/events.js';
import {
	forgetSelf,
	pruneSelf,
	sampleSelf,
	selfHistory,
	tellFolders,
	tellUnhandled,
	tellApps,
	tellWorkers
} from './self.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('panel self history', () => {
	it('writes a row a minute and gives the last day in 15-minute averages', async () => {
		const db = testDb();
		const now = Date.parse('2026-12-19T12:00:00Z');
		expect(await sampleSelf(db, new Date(now - 60_000))).toBe(true);
		// the same minute twice keeps one row
		expect(await sampleSelf(db, new Date(now - 59_000))).toBe(true);
		db.insert(selfSample)
			.values({ at: new Date(now - 30 * 60_000).toISOString(), panelCpu: 3.5, panelRss: 1 })
			.run();
		db.insert(selfSample)
			.values({ at: new Date(now - 2 * 86_400_000).toISOString(), panelCpu: 9, panelRss: 1 })
			.run();
		const h = selfHistory(db, now);
		expect(h).toHaveLength(2);
		expect(h[1]).toMatchObject({ panelCpu: 1.5, agentCpu: 0.4, agentRss: 50_000_000 });
		expect(h[0]).toMatchObject({ panelCpu: 3.5, agentCpu: null });
		expect(h.every((p) => Date.parse(p.at) % (15 * 60_000) === 0)).toBe(true);
		// a week is kept
		expect(await pruneSelf(db, now + 6 * 86_400_000)).toBe(1);
		expect(db.select().from(selfSample).all()).toHaveLength(2);
	});
});

// regression: heavy work without its limits was only a line in the agent's log
it('raises an alert while heavy work has no limits or is held back', () => {
	const db = testDb();
	tellWorkers('limited', db);
	expect(openAlertCount(db)).toBe(0);
	tellWorkers('unlimited', db);
	tellWorkers('unlimited', db);
	expect(openAlertCount(db)).toBe(1);
	tellWorkers('waiting', db);
	expect(openAlertCount(db)).toBe(1);
	tellWorkers('limited', db);
	expect(openAlertCount(db)).toBe(0);
});

// regression: the agent gave up on the limits of the apps after five tries, and told nobody
it('raises an alert while the apps cannot be given their limits', () => {
	const db = testDb();
	tellApps([], db);
	expect(openAlertCount(db)).toBe(0);
	tellApps(['memory'], db);
	tellApps(['cpu', 'memory', 'pids'], db);
	expect(openAlertCount(db)).toBe(1);
	const [alert] = db.select().from(notificationEvent).all();
	expect(alert.body).toContain('işlemci payı, bellek, işlem sayısı');
	tellApps([], db);
	expect(openAlertCount(db)).toBe(0);
});

// regression: an app folder the agent could not bring to its safe layout was only a line in
// the agent's log
it('raises an alert for each app folder that is not in its safe layout, and closes it', async () => {
	const db = testDb();
	tellFolders([], db);
	expect(openAlertCount(db)).toBe(0);
	tellFolders(['shop', 'blog'], db);
	tellFolders(['shop', 'blog'], db);
	expect(openAlertCount(db)).toBe(2);
	tellFolders(['blog'], db);
	expect(openAlertCount(db)).toBe(1);
	tellFolders([], db);
	expect(openAlertCount(db)).toBe(0);
	// the sampler of every minute passes on what the agent's answer names
	call.mockResolvedValueOnce({ usage: { rssBytes: 1, cpuPct: 0.1 }, unsecured: ['shop'] });
	await sampleSelf(db, new Date());
	expect(openAlertCount(db)).toBe(1);
	await sampleSelf(db, new Date());
	expect(openAlertCount(db)).toBe(0);
});

// regression: a promise nobody handled ended the process; now it goes on, and says so
it('tells of promises nobody handled once for each time their count grew', () => {
	const db = testDb();
	forgetSelf();
	const told = () => db.select().from(notificationEvent).all().length;
	tellUnhandled('panel', undefined, db);
	tellUnhandled('panel', 0, db);
	tellUnhandled('agent', 0, db);
	expect(told()).toBe(0);
	tellUnhandled('panel', 2, db);
	tellUnhandled('panel', 2, db);
	expect(told()).toBe(1);
	tellUnhandled('panel', 3, db);
	expect(told()).toBe(2);
	// a new process counts from nothing: 1 after 3 is one new error
	tellUnhandled('panel', 1, db);
	expect(told()).toBe(3);
	// what the agent counted before this panel first looked is told as well
	tellUnhandled('agent', 4, db);
	expect(told()).toBe(4);
	forgetSelf();
});

it('asks for the restarts when the panel has started and when the agent is another process', async () => {
	const db = testDb();
	forgetSelf();
	let pid = 100;
	const asked: string[] = [];
	call.mockImplementation(((op: string) => {
		asked.push(op);
		return Promise.resolve(
			op === 'agent.ping'
				? { pid, usage: { rssBytes: 1, cpuPct: 0.1 } }
				: { boot: 'b', units: [{ unit: 'atc-agent.service', restarts: 0, reason: null, at: null }] }
		);
	}) as never);
	const restarts = () => asked.filter((op) => op === 'system.unitRestarts').length;
	await sampleSelf(db);
	await sampleSelf(db);
	expect(restarts()).toBe(1);
	pid = 101;
	await sampleSelf(db);
	await sampleSelf(db);
	expect(restarts()).toBe(2);
	forgetSelf();
});
