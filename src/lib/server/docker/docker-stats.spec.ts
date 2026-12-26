import { describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string) => {
			if (op !== 'docker.stats') throw new Error(op);
			calls.n++;
			return Promise.resolve({
				stats: ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'].map((id) => ({
					id,
					cpuPct: 1,
					memoryBytes: 2,
					memoryLimit: 0,
					netRx: 0,
					netTx: 0
				}))
			});
		}
	}
}));

import { bustScope } from '#lib/server/platform/cache.js';
import { containerStats } from './docker.js';

// regression (user report): every page and the minute sample asked the engine on their own, one
// request per container at once
describe('container stats collector', () => {
	it('serves every reader from one reading until it is refreshed', async () => {
		const all = await containerStats();
		const one = await containerStats(['bbbbbbbbbbbb0123456789']);
		await Promise.all([containerStats(), containerStats(['aaaaaaaaaaaa'])]);
		expect(all.map((s) => s.id)).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
		expect(one.map((s) => s.id)).toEqual(['bbbbbbbbbbbb']);
		expect(calls.n).toBe(1);
		bustScope('docker');
		await containerStats();
		expect(calls.n).toBe(2);
	});
});
