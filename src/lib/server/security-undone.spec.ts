// audit 2026-12-23: a change to SSH or the firewall that nobody kept is put back by the agent's
// timer, without the panel. The panel says so once and sets again what it keeps in step with them.
import { describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() =>
	vi.fn<(op: string, params?: unknown) => Promise<unknown>>(() =>
		Promise.resolve({ usage: { rssBytes: 1, cpuPct: 0.1 } })
	)
);
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call } }));
vi.mock('#lib/shared/node/self-usage.js', () => ({
	selfUsage: () => ({ rssBytes: 1, cpuPct: 1 })
}));
const vpn = vi.hoisted(() => ({ set: false, applied: 0, fails: false }));
vi.mock('#lib/server/vpn/store.js', () => ({
	getVpn: () => (vpn.set ? { enabled: true } : undefined),
	listRules: () => []
}));
vi.mock('#lib/server/vpn/apply.js', () => ({
	applyVpn: () => {
		vpn.applied++;
		return vpn.fails ? Promise.reject(new Error('the agent is busy')) : Promise.resolve(true);
	}
}));

import { createDb, runMigrations } from './db/index.js';
import { recentEvents } from './notify/events.js';
import { tellUndone } from './security-undone.js';
import { sampleSelf } from './self.js';

const at = '2026-12-23T20:10:00.000Z';
function fresh() {
	const db = createDb(':memory:');
	runMigrations(db);
	Object.assign(vpn, { set: false, applied: 0, fails: false });
	return db;
}

describe('a change nobody kept', () => {
	it('is announced once and the agent is told so', async () => {
		const db = fresh();
		const acked: string[] = [];
		const ack = (area: string) => Promise.resolve(acked.push(area));
		await tellUndone([{ area: 'ssh', at, ok: true }], { db, ack });
		const [event, ...more] = recentEvents(10, db);
		expect(more).toEqual([]);
		expect(event).toMatchObject({ kind: 'security.undone', key: 'ssh', severity: 'warning' });
		expect(event.title).toContain('SSH');
		expect(acked).toEqual(['ssh']);
		// nothing to say: nothing is said, and nothing is set again
		await tellUndone([], { db, ack });
		expect(recentEvents(10, db)).toHaveLength(1);
		expect(vpn.applied).toBe(0);
	});

	it('is a critical alert with the reason when the earlier settings could not be put back', async () => {
		const db = fresh();
		await tellUndone([{ area: 'firewall', at, ok: false, error: 'ufw: lock held' }], {
			db,
			ack: () => Promise.resolve()
		});
		const [event] = recentEvents(10, db);
		expect(event).toMatchObject({ kind: 'security.undone', key: 'firewall', severity: 'critical' });
		expect(JSON.stringify(event)).toContain('ufw: lock held');
	});

	it('has the ports the VPN closes set again, only where there is a VPN', async () => {
		const db = fresh();
		const ack = () => Promise.resolve();
		await tellUndone([{ area: 'ssh', at, ok: true }], { db, ack });
		expect(vpn.applied).toBe(0);
		vpn.set = true;
		await tellUndone(
			[
				{ area: 'ssh', at, ok: true },
				{ area: 'firewall', at, ok: true }
			],
			{ db, ack }
		);
		// once for both
		expect(vpn.applied).toBe(1);
	});

	it('is announced although the agent cannot be told and the VPN cannot be set', async () => {
		const db = fresh();
		vpn.set = true;
		vpn.fails = true;
		await expect(
			tellUndone([{ area: 'ssh', at, ok: true }], {
				db,
				ack: () => Promise.reject(new Error('the agent does not answer'))
			})
		).resolves.toBeUndefined();
		expect(recentEvents(10, db)).toHaveLength(1);
		expect(vpn.applied).toBe(1);
	});

	it('reaches the panel with the answer the agent gives every minute', async () => {
		const db = fresh();
		call.mockClear();
		call.mockResolvedValueOnce({
			usage: { rssBytes: 1, cpuPct: 0.1 },
			undone: [{ area: 'firewall', at, ok: true }]
		});
		await sampleSelf(db, new Date());
		expect(recentEvents(10, db).map((e) => e.kind)).toEqual(['security.undone']);
		// the agent was told that it was said
		expect(call.mock.calls.map((c) => c[0])).toEqual(['agent.ping', 'undo.ack']);
		// an answer that names nothing says nothing
		await sampleSelf(db, new Date());
		expect(recentEvents(10, db)).toHaveLength(1);
	});
});
