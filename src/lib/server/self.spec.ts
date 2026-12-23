import { describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() =>
	vi.fn(() => Promise.resolve<unknown>({ usage: { rssBytes: 50_000_000, cpuPct: 0.4 } }))
);
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call } }));
vi.mock('#lib/shared/node/self-usage.js', () => ({
	selfUsage: () => ({ rssBytes: 60_000_000, cpuPct: 1.5 })
}));

import { createDb, runMigrations } from './db/index.js';
import { selfSample } from './db/schema.js';
import { openAlertCount } from './notify/events.js';
import { pruneSelf, sampleSelf, selfHistory, tellFolders, tellWorkers } from './self.js';

describe('panel self history', () => {
	it('writes a row a minute and gives the last day in 15-minute averages', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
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

// review: heavy work without its limits was only a line in the agent's log
it('raises an alert while heavy work has no limits or is held back', () => {
	const db = createDb(':memory:');
	runMigrations(db);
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

// audit 2026-12-23: an app folder the agent could not bring to its safe layout was only a line in
// the agent's log
it('raises an alert for each app folder that is not in its safe layout, and closes it', async () => {
	const db = createDb(':memory:');
	runMigrations(db);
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
