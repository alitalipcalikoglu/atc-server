import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb, MIGRATIONS_FOLDER, runMigrations } from './db/index.js';
import { pause } from './backup-pause.js';
import type { AgentLike } from './agent/client.js';
import { COMPOSE_LABEL } from '#lib/docker.js';

describe('stopping apps for a backup', () => {
	afterEach(() => vi.useRealTimers());

	// regression: a stop answering after the time limit stayed stopped, and the loop went on stopping
	it('after the time limit nothing more stops, and a stop under way is undone', async () => {
		vi.useFakeTimers();
		const db = createDb(':memory:');
		runMigrations(db, MIGRATIONS_FOLDER);
		const calls: string[] = [];
		let release = () => {};
		const container = (name: string) => ({
			name,
			state: 'running',
			labels: { [COMPOSE_LABEL]: 'shop' }
		});
		const a = {
			call: (op: string, params: { id?: string; action?: string }) => {
				if (op === 'docker.containers')
					return Promise.resolve({ containers: [container('shop-web'), container('shop-worker')] });
				calls.push(`${params.action} ${params.id}`);
				// the first stop hangs past the limit
				if (params.action === 'stop' && params.id === 'shop-web')
					return new Promise<void>((done) => (release = done));
				return Promise.resolve();
			}
		} as unknown as AgentLike;
		const run = pause(
			{
				apps: [],
				docker: [{ kind: 'stack', name: 'shop', volumes: [], databases: [] }]
			},
			{ db, agent: a }
		);
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		// the limit started everything again; it waits for the stop that is still answering
		expect(calls).toEqual(['stop shop-web']);
		release();
		const { end } = await run;
		const ended = await end();
		expect(ended.cut).toBe(true);
		expect(calls).toEqual(['stop shop-web', 'start shop-web']);
	});
});
