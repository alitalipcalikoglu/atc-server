// audit 2026-12-23: the pm2 daemon ran from the installation on, with no app under it too
import { describe, expect, it, vi } from 'vitest';

vi.mock('../exec.ts', () => ({ exec: vi.fn(() => Promise.resolve({ stdout: '', stderr: '' })) }));
const { restIfEmpty, wake } = await import('./pm2.ts');
type Deps = Parameters<typeof restIfEmpty>[0];

function server(state: { active: boolean; marked: boolean; count: number; stopFails?: boolean }) {
	const did: string[] = [];
	const deps: Deps = {
		marked: () => Promise.resolve(state.marked),
		active: () => Promise.resolve(state.active),
		count: () => Promise.resolve(state.count),
		mark: () => Promise.resolve(void (did.push('mark'), (state.marked = true))),
		unmark: () => Promise.resolve(void (did.push('unmark'), (state.marked = false))),
		stop: () => {
			did.push('stop');
			if (state.stopFails) return Promise.reject(new Error('timed out'));
			state.active = false;
			return Promise.resolve();
		},
		start: () => Promise.resolve(void (did.push('start'), (state.active = true)))
	};
	return { deps, did, state };
}

describe('pm2 with nothing under it', () => {
	it('is stopped, the mark first: a boot in between does not bring it back', async () => {
		const s = server({ active: true, marked: false, count: 0 });
		expect(await restIfEmpty(s.deps)).toBe(true);
		expect(s.did).toEqual(['mark', 'stop']);
	});

	it('stays while it holds a process, a stopped one too, and is not asked while it is down', async () => {
		const busy = server({ active: true, marked: false, count: 1 });
		expect(await restIfEmpty(busy.deps)).toBe(false);
		const down = server({ active: false, marked: false, count: 0 });
		expect(await restIfEmpty(down.deps)).toBe(false);
		expect([...busy.did, ...down.did]).toEqual([]);
	});

	it('comes back at the next boot when it could not be stopped', async () => {
		const s = server({ active: true, marked: false, count: 0, stopFails: true });
		await expect(restIfEmpty(s.deps)).rejects.toThrow('timed out');
		expect(s.state.marked).toBe(false);
	});

	it('is started for the first app, the mark gone first, and left alone when it never rested', async () => {
		const resting = server({ active: false, marked: true, count: 0 });
		await wake(resting.deps);
		expect(resting.did).toEqual(['unmark', 'start']);
		const running = server({ active: true, marked: false, count: 3 });
		await wake(running.deps);
		expect(running.did).toEqual([]);
	});
});
