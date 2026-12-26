// audit 2026-12-23: in an app of several processes the log of one that could not be read was
// passed over without a word, so its lines were simply missing
import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string, params: { name: string }) =>
			op === 'pm2.logs' && params.name === 'app-shop:worker'
				? Promise.reject(new Error('timeout'))
				: Promise.resolve({ out: [`${params.name} up`], err: [] })
	},
	streamOp: vi.fn()
}));

const { appLogs } = await import('./app-runtime.js');

describe('the logs of an app with several processes', () => {
	it('say which process could not be read, in the place of its lines', async () => {
		const procs = ['app-shop:web', 'app-shop:worker'].map((name) => ({
			name
		})) as unknown as Parameters<typeof appLogs>[2];
		const logs = await appLogs({ id: 'shop' }, 50, procs);
		expect(logs.out).toEqual(['[web] app-shop:web up']);
		expect(logs.err).toEqual(['[worker] (the log of this process could not be read: timeout)']);
	});
});
