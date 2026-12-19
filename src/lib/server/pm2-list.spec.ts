import { describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const { agentHooks } = await importActual<typeof import('./agent/client.js')>();
	return {
		agentHooks,
		agent: {
			call: (op: string) => {
				calls.push(op);
				const done = () => agentHooks.done.forEach((h) => h(op as never));
				if (op === 'pm2.list')
					return Promise.resolve({
						processes: ['app-shop', 'app-shop:worker', 'app-blog', 'other'].map((name) => ({
							name,
							status: 'online',
							cpuPct: 1,
							memoryBytes: 10
						}))
					}).finally(done);
				return Promise.resolve({ ok: true }).finally(done);
			}
		}
	};
});

import { appOfProcess } from './apps.js';
import { appAction, appProcesses } from './app-runtime.js';

// regression (user report): every reader asked pm2 for its whole list again and filtered it per app
describe('pm2 process list', () => {
	it('is read once for every reader within a few seconds and again after a change', async () => {
		const [a, b] = await Promise.all([appProcesses(['shop']), appProcesses(['blog', 'gone'])]);
		await appProcesses(['shop']);
		expect(calls.filter((c) => c === 'pm2.list')).toHaveLength(1);
		expect(a.get('shop')).toMatchObject({ status: 'online' });
		expect(b.get('blog')).toMatchObject({ status: 'online' });
		expect(b.get('gone')).toBeNull();
		await appAction({ id: 'shop' }, 'restart').catch(() => undefined);
		await appProcesses(['shop']);
		expect(calls.filter((c) => c === 'pm2.list').length).toBeGreaterThan(1);
	});

	it('knows the app of a process from its name', () => {
		expect(appOfProcess('app-shop')).toBe('shop');
		expect(appOfProcess('app-shop:worker')).toBe('shop');
		expect(appOfProcess('nginx')).toBeNull();
	});
});
