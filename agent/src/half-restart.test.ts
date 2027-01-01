// regression: a restart is a stop and a start; what was cut between them stayed stopped, also after
// the next boot of the server
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { currentSignal, withSignal } from './cancel.ts';
import { endHalfRestarts, onHalfRestart, restartNotWanted, startedAgain } from './half-restart.ts';

let dir = '';
beforeEach(() => {
	dir = join(tempDir('restart-'), 'notes');
	vi.stubEnv('ATC_RESTART_NOTES', dir);
});
const web = { kind: 'container', id: 'web' } as const;
const notes = () => readdirSync(dir);

describe('a restart in two steps', () => {
	it('notes what it stops until it runs again', async () => {
		const seen: number[] = [];
		const look = () => Promise.resolve(void seen.push(notes().length));
		await startedAgain(web, look, look, 1000);
		expect(seen).toEqual([1, 1]);
		expect(notes()).toEqual([]);
	});

	it('still starts what a cancel found half stopped, under a signal of its own', async () => {
		const gone = new AbortController();
		let started: boolean | undefined;
		const stop = () => {
			gone.abort();
			return Promise.reject(new Error('cancelled'));
		};
		const start = () => Promise.resolve(void (started = currentSignal()?.aborted === false));
		await withSignal(gone.signal, () =>
			expect(startedAgain(web, stop, start, 1000)).rejects.toThrow('cancelled')
		);
		expect(started).toBe(true);
		expect(notes()).toEqual([]);
	});
});

describe('the start of the agent', () => {
	const left = (name: string, note: unknown) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, name), typeof note === 'string' ? note : JSON.stringify(note));
	};

	it('starts what an agent that ended had stopped, once Docker answers', async () => {
		const asked: string[] = [];
		onHalfRestart('container', ({ id }) => {
			asked.push(id);
			return asked.length === 1 ? Promise.reject(new Error('no Docker yet')) : Promise.resolve();
		});
		left('a', { ...web, at: Date.now() });
		expect(await endHalfRestarts([0, 0])).toEqual(['web']);
		expect(asked).toEqual(['web', 'web']);
		expect(notes()).toEqual([]);
	});

	// regression: it was started again over the head of whoever had stopped it meanwhile
	it('starts nothing that somebody stopped while it waited for Docker', async () => {
		const asked: string[] = [];
		onHalfRestart('container', async ({ id }) => {
			asked.push(id);
			await restartNotWanted('container', () => Promise.resolve(['a1b2', 'web']));
			throw new Error('no Docker yet');
		});
		left('a', { ...web, at: Date.now() });
		left('b', { ...web, kind: 'stack', at: Date.now() });
		onHalfRestart('stack', () => Promise.resolve());
		expect(await endHalfRestarts([0, 0])).toEqual(['web']);
		expect(asked).toEqual(['web']);
		expect(notes()).toEqual([]);
	});

	it('leaves alone what is long over or was never written whole', async () => {
		const asked: string[] = [];
		onHalfRestart('container', ({ id }) => Promise.resolve(void asked.push(id)));
		left('old', { ...web, at: Date.now() - 2 * 86_400_000 });
		left('cut', '{"kind":"cont');
		expect(await endHalfRestarts([0])).toEqual([]);
		expect(asked).toEqual([]);
		expect(notes()).toEqual([]);
	});
});
