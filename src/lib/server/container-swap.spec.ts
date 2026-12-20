import { describe, expect, it } from 'vitest';
import { recoverSwaps, swapContainer } from './container-swap.js';
import { withUnnamedVolumes } from './docker.js';

/** Containers by name with their state; renames and actions work on them like the engine does. */
function engine(start: Record<string, string>) {
	const c = new Map(Object.entries(start));
	const take = (name: string) => {
		const state = c.get(name);
		if (state === undefined) throw new Error(`no such container: ${name}`);
		return state;
	};
	const run = (op: string, p: { id: string; name: string; action: string }) => {
		if (op === 'docker.containers')
			return { containers: [...c].map(([name, state]) => ({ name, state })) };
		const state = take(p.id);
		if (op === 'docker.container.inspect') return { state, exitCode: state === 'exited' ? 127 : 0 };
		if (op === 'docker.logs') return { lines: [{ stream: 'err', line: 'exec: not found' }] };
		if (op === 'docker.container.rename') {
			if (c.has(p.name)) throw new Error('name in use');
			c.delete(p.id);
			c.set(p.name, state);
		} else if (p.action === 'remove') c.delete(p.id);
		else c.set(p.id, p.action === 'start' ? 'running' : 'exited');
		return {};
	};
	const call = (op: string, p: never) =>
		new Promise((done) => {
			done(run(op, p));
		});
	return { c, agent: { call } as never };
}

describe('replacing a container', () => {
	it('leaves only the new one', async () => {
		const { c, agent } = engine({ web: 'running' });
		const create = () => {
			expect([...c.values()]).toEqual(['exited']);
			c.set('web', 'running');
			return Promise.resolve({ id: 'new' });
		};
		await swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined);
		expect([...c]).toEqual([['web', 'running']]);
	});

	// regression (audit): the old one was removed first, so a refused new one left nothing
	it('runs the old one again when the new one is refused, also half made', async () => {
		for (const halfMade of [false, true]) {
			const { c, agent } = engine({ web: 'running' });
			const create = () => {
				if (halfMade) c.set('web', 'created');
				return Promise.reject(new Error('port is already allocated'));
			};
			await expect(
				swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined)
			).rejects.toThrow('already allocated');
			expect([...c]).toEqual([['web', 'running']]);
		}
	});

	it('runs the old one again when the new one ends at once, and shows why', async () => {
		const { c, agent } = engine({ web: 'running' });
		const lines: string[] = [];
		const create = () => {
			c.set('web', 'exited');
			return Promise.resolve({ id: 'new' });
		};
		await expect(
			swapContainer(agent, { name: 'web', state: 'running' }, create, (l) => lines.push(l))
		).rejects.toThrow('127');
		expect([...c]).toEqual([['web', 'running']]);
		expect(lines).toContain('exec: not found');
	});

	it('ends what a stop of the panel cut short', async () => {
		const { c, agent } = engine({
			'web-atc-old-17': 'exited',
			'api-atc-old-17': 'exited',
			api: 'running',
			other: 'exited'
		});
		expect(await recoverSwaps(agent)).toBe(2);
		expect(Object.fromEntries(c)).toEqual({ web: 'running', api: 'running', other: 'exited' });
	});

	// both run on volumes of the database: they end before it starts on the same files again
	it('ends a version change the panel did not finish', async () => {
		const { c, agent } = engine({
			'db-atc-old-17': 'exited',
			'db-atc-upgrade-from': 'running',
			'db-atc-upgrade-to-atc-old-18': 'running'
		});
		expect(await recoverSwaps(agent)).toBe(3);
		expect([...c]).toEqual([['db', 'running']]);
	});

	it('gives the new one the volumes the image had made for the old one', () => {
		const anonymous = 'f'.repeat(64);
		const mounts = [
			{ type: 'volume', source: 'data', destination: '/data' },
			{ type: 'volume', source: anonymous, destination: '/cache' },
			{ type: 'volume', source: 'e'.repeat(64), destination: '/taken' }
		];
		const form = [
			{ name: 'data', path: '/data' },
			{ name: 'mine', path: '/taken' }
		];
		expect(withUnnamedVolumes(form, mounts)).toEqual([
			...form,
			{ name: anonymous, path: '/cache' }
		]);
	});
});
