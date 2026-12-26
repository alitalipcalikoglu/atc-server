// audit 2026-12-23: the minute's sampler asked for the status of Docker before the list, and the
// status is the engine's `/info`
import { beforeEach, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ ops: [] as string[], down: false }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string) => {
			calls.ops.push(op);
			if (calls.down) return Promise.reject(new Error('connect ENOENT /var/run/docker.sock'));
			if (op === 'docker.containers')
				return Promise.resolve({
					containers: [{ id: 'a1', name: 'web', state: 'running', status: 'Up 2 hours' }]
				});
			if (op === 'docker.stats')
				return Promise.resolve({ stats: [{ id: 'a1', cpuPct: 3, memoryBytes: 1000 }] });
			return Promise.reject(new Error(`unexpected ${op}`));
		}
	}
}));
vi.mock('#lib/server/fake.js', () => ({ fake: () => false }));

const { createDb, runMigrations } = await import('#lib/server/db/index.js');
const { sampleContainers } = await import('./container-usage.js');

beforeEach(() => {
	calls.ops = [];
	calls.down = false;
});

it('asks for the list alone, never for the status of Docker', async () => {
	const db = createDb(':memory:');
	runMigrations(db);
	expect(await sampleContainers(db, new Date('2026-12-24T10:00:00Z'))).toBe(1);
	expect(calls.ops).not.toContain('docker.status');
	expect(calls.ops[0]).toBe('docker.containers');
});

it('samples nothing, and says nothing, while Docker does not answer', async () => {
	const db = createDb(':memory:');
	runMigrations(db);
	calls.down = true;
	expect(await sampleContainers(db, new Date('2026-12-24T10:00:00Z'))).toBe(0);
	expect(calls.ops).toEqual(['docker.containers']);
});
