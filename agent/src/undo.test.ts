// regression: a change to SSH or the firewall that shut the administrator out stayed for good;
// nothing put the earlier state back when nobody confirmed the change.
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	ackUndone,
	arm,
	keep,
	onUndo,
	resumeUndo,
	setUndoTimers,
	undo,
	undoMain,
	undoneNow,
	undoState
} from './undo.ts';

let dir = '';
const timers = { started: [] as [string, number][], stopped: [] as string[], fails: false };
const restored: unknown[] = [];
let failures = 0;

beforeEach(() => {
	dir = tempDir('atc-undo-');
	process.env.ATC_UNDO_DIR = dir;
	process.env.ATC_UNDO_SECONDS = '600';
	process.env.ATC_UNDO_RETRY_MS = '1';
	Object.assign(timers, { started: [], stopped: [], fails: false });
	restored.length = 0;
	failures = 0;
	setUndoTimers({
		start: (area, seconds) => {
			if (timers.fails) return Promise.reject(new Error('systemd-run: not found'));
			timers.started.push([area, seconds]);
			return Promise.resolve();
		},
		stop: (area) => {
			timers.stopped.push(area);
			return Promise.resolve();
		}
	});
	onUndo('ssh', (state) => {
		if (failures-- > 0) return Promise.reject(new Error('sshd is busy'));
		restored.push(state);
		return Promise.resolve();
	});
	onUndo('firewall', (state) => {
		restored.push(state);
		return Promise.resolve();
	});
});
afterEach(async () => {
	vi.useRealTimers();
	// the clocks of records that still wait
	for (const area of ['ssh', 'firewall'] as const) await keep(area);
	setUndoTimers(null);
	await rm(dir, { recursive: true, force: true });
});

const record = async (area: string) =>
	JSON.parse(await readFile(join(dir, `${area}.waiting.json`), 'utf8')) as {
		deadline: string;
		armedAt: string;
		restore: unknown;
	};
/** Moves the moment the earlier state comes back into the past. */
async function due(area: string, agoMs = 1000): Promise<void> {
	const r = await record(area);
	await writeFile(
		join(dir, `${area}.waiting.json`),
		JSON.stringify({ area, ...r, deadline: new Date(Date.now() - agoMs).toISOString() })
	);
}

describe('a change on trial', () => {
	it('waits with the state from before it and a timer that outlives the agent', async () => {
		const before = Date.now();
		const { deadline } = await arm('ssh', { port: 22 });
		expect(Date.parse(deadline) - before).toBeGreaterThanOrEqual(600_000);
		expect(Date.parse(deadline) - before).toBeLessThan(605_000);
		expect(timers.started).toHaveLength(1);
		expect(timers.started[0]![0]).toBe('ssh');
		expect(timers.started[0]![1]).toBeGreaterThan(595);
		expect(await undoState('ssh')).toEqual({
			undo: { deadline, armedAt: (await record('ssh')).armedAt }
		});
		expect(await undoState('firewall')).toEqual({});
		// only root reads what was in force
		expect((await readdir(dir)).sort()).toEqual(['ssh.waiting.json']);
	});

	it('stays when the administrator keeps it', async () => {
		await arm('ssh', { port: 22 });
		expect(await keep('ssh')).toBe(true);
		expect(timers.stopped).toContain('ssh');
		expect(await undoState('ssh')).toEqual({});
		// nothing waits any more: neither a second "keep" nor the timer finds anything
		expect(await keep('ssh')).toBe(false);
		expect(await undo('ssh', true)).toBe('none');
		expect(restored).toEqual([]);
	});

	it('ends what was waiting for the decision once it is kept, and only then', async () => {
		const ended: unknown[] = [];
		onUndo(
			'firewall',
			() => Promise.resolve(),
			(state) => Promise.resolve(void ended.push(state))
		);
		await arm('firewall', { port: 22 });
		expect(ended).toEqual([]);
		await keep('firewall');
		await keep('firewall');
		expect(ended).toEqual([{ port: 22 }]);
	});

	it('is undone when its time has come and nobody kept it', async () => {
		await arm('ssh', { port: 22 });
		// the timer of a change whose time has not come yet does nothing
		expect(await undo('ssh', true)).toBe('none');
		expect(restored).toEqual([]);
		await due('ssh');
		expect(await undo('ssh', true)).toBe('undone');
		expect(restored).toEqual([{ port: 22 }]);
		const state = await undoState('ssh');
		expect(state.undo).toBeUndefined();
		expect(state.undone).toMatchObject({ ok: true });
		expect(await undoneNow()).toEqual([{ ...state.undone, area: 'ssh' }]);
		// too late to keep it
		expect(await keep('ssh')).toBe(false);
	});

	it('is announced once, shown on its page for a day, and then forgotten', async () => {
		await arm('ssh', { port: 22 });
		await undo('ssh', false);
		const { undone } = await undoState('ssh');
		expect(await undoneNow()).toHaveLength(1);
		await ackUndone('ssh');
		expect(await undoneNow()).toEqual([]);
		// the page still says what happened
		expect((await undoState('ssh')).undone).toEqual(undone);
		const old = { ...undone, told: true, at: new Date(Date.now() - 25 * 3600_000).toISOString() };
		await writeFile(join(dir, 'ssh.done.json'), JSON.stringify(old));
		expect((await undoState('ssh')).undone).toBeUndefined();
		expect(await undoneNow()).toEqual([]);
		expect(await readdir(dir)).toEqual([]);
		// one nobody announced is not dropped over its age
		await writeFile(join(dir, 'ssh.done.json'), JSON.stringify({ ...old, told: false }));
		expect(await undoneNow()).toEqual([{ at: old.at, ok: true, area: 'ssh' }]);
	});

	it('is refused while the earlier settings are on their way back', async () => {
		await writeFile(join(dir, 'ssh.undoing.json'), '{}');
		await expect(arm('ssh', { port: 2222 })).rejects.toMatchObject({
			code: 'busy',
			detail: { reason: 'undoing' }
		});
		expect(await undoState('ssh')).toEqual({});
		// one that was taken long ago and never finished holds nothing up
		const long = new Date(Date.now() - 10 * 60_000);
		await utimes(join(dir, 'ssh.undoing.json'), long, long);
		await expect(arm('ssh', { port: 2222 })).resolves.toMatchObject({});
		// regression: taken while the clock was hours ahead, it was "a moment ago" until the clock had
		// caught up, and no change was possible until then
		await keep('ssh');
		await writeFile(join(dir, 'ssh.undoing.json'), '{}');
		const ahead = new Date(Date.now() + 5 * 3600_000);
		await utimes(join(dir, 'ssh.undoing.json'), ahead, ahead);
		await expect(arm('ssh', { port: 2222 })).resolves.toMatchObject({});
	});

	it('goes back to the last state somebody kept, not to one that was on trial itself', async () => {
		const first = await arm('ssh', { port: 22 });
		const armedAt = (await record('ssh')).armedAt;
		await new Promise((r) => setTimeout(r, 5));
		const second = await arm('ssh', { port: 2222 });
		expect(Date.parse(second.deadline)).toBeGreaterThan(Date.parse(first.deadline));
		expect(await record('ssh')).toMatchObject({ armedAt, restore: { port: 22 } });
		await due('ssh');
		await undo('ssh', true);
		expect(restored).toEqual([{ port: 22 }]);
	});

	it('is forgotten when the change was not made after all', async () => {
		const first = await arm('ssh', { port: 22 });
		const waiting = await record('ssh');
		// a second change that failed: the first still waits, with the time it had
		await (await arm('ssh', { port: 2222 })).cancel();
		expect(await record('ssh')).toEqual(waiting);
		expect((await undoState('ssh')).undo?.deadline).toBe(first.deadline);
		// the only one failed: nothing waits
		await keep('ssh');
		await (await arm('firewall', 'rules')).cancel();
		expect(await undoState('firewall')).toEqual({});
		expect(timers.stopped).toContain('firewall');
	});

	it('is undone by one of two that come at the same moment, and once', async () => {
		await arm('firewall', 'rules from before');
		await due('firewall');
		const both = await Promise.all([undo('firewall', true), undo('firewall', false)]);
		expect(both.sort()).toEqual(['none', 'undone']);
		expect(restored).toEqual(['rules from before']);
	});

	it('is undone at once when the administrator asks, and the timer is stopped', async () => {
		await arm('firewall', 'rules from before');
		timers.stopped.length = 0;
		expect(await undo('firewall', false)).toBe('undone');
		expect(restored).toEqual(['rules from before']);
		expect(timers.stopped).toEqual(['firewall']);
	});

	it('is tried a second time, and says why when the earlier state cannot be put back', async () => {
		await arm('ssh', { port: 22 });
		failures = 1;
		expect(await undo('ssh', false)).toBe('undone');
		expect(restored).toEqual([{ port: 22 }]);
		await arm('ssh', { port: 22 });
		failures = 2;
		expect(await undo('ssh', false)).toBe('failed');
		expect((await undoState('ssh')).undone).toMatchObject({ ok: false, error: 'sshd is busy' });
		expect(await undoMain('ssh')).toBe(0);
	});

	it('starts a new trial without the outcome of the last one', async () => {
		await arm('ssh', { port: 22 });
		await undo('ssh', false);
		expect((await undoState('ssh')).undone).toBeDefined();
		await arm('ssh', { port: 22 });
		expect((await undoState('ssh')).undone).toBeUndefined();
	});

	it('is undone by the agent itself where no timer of systemd could be set', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		timers.fails = true;
		await arm('ssh', { port: 22 });
		await vi.advanceTimersByTimeAsync(600_000 + 14_000);
		expect(restored).toEqual([]);
		await vi.advanceTimersByTimeAsync(2000);
		// the clock stays where it is until the work is done: it asks the time on its way
		await vi.waitFor(() => expect(restored).toEqual([{ port: 22 }]));
	});
});

describe('an agent that starts while a change is on trial', () => {
	it('sets the timer again for the time that is left', async () => {
		await arm('ssh', { port: 22 });
		const r = await record('ssh');
		await writeFile(
			join(dir, 'ssh.waiting.json'),
			JSON.stringify({ area: 'ssh', ...r, deadline: new Date(Date.now() + 90_000).toISOString() })
		);
		timers.started.length = 0;
		await resumeUndo();
		expect(timers.started).toHaveLength(1);
		expect(timers.started[0]![1]).toBeGreaterThan(85);
		expect(timers.started[0]![1]).toBeLessThanOrEqual(90);
		expect(restored).toEqual([]);
	});

	it('does what came due while the server was off', async () => {
		await arm('ssh', { port: 22 });
		await arm('firewall', 'rules from before');
		await due('ssh', 3600_000);
		await resumeUndo();
		expect(restored).toEqual([{ port: 22 }]);
		expect((await undoState('ssh')).undone).toMatchObject({ ok: true });
		// the other still has time
		expect((await undoState('firewall')).undo).toBeDefined();
	});

	// regression: on a full disk the note of how the undo ended was refused and its record stayed;
	// the next start put the old settings over those made since
	it('ends an undo whose outcome could not be written down', async () => {
		await arm('ssh', { port: 22 });
		await due('ssh');
		await mkdir(join(dir, 'ssh.done.json'));
		expect(await undo('ssh', true)).toBe('undone');
		expect(await readdir(dir)).toEqual(['ssh.done.json']);
		await resumeUndo();
		expect(restored).toEqual([{ port: 22 }]);
	});

	it('does not put a record of before over a change that waits', async () => {
		const taken = join(dir, 'ssh.undoing.json');
		const old = new Date(Date.now() - 10 * 60_000);
		const cut = { area: 'ssh', armedAt: old, deadline: old, restore: { port: 22 } };
		await writeFile(taken, JSON.stringify(cut));
		await utimes(taken, old, old);
		// that undo was cut, so what was in force before it is still what this trial goes back to
		await arm('ssh', { port: 9 });
		expect((await record('ssh')).restore).toEqual({ port: 22 });
		expect(await readdir(dir)).toEqual(['ssh.waiting.json']);
		// one that ended and only left its record says nothing any more
		await keep('ssh');
		await writeFile(taken, JSON.stringify(cut));
		await utimes(taken, old, old);
		await writeFile(
			join(dir, 'ssh.done.json'),
			JSON.stringify({ at: new Date().toISOString(), ok: true })
		);
		await resumeUndo();
		expect(restored).toEqual([]);
		expect(await readdir(dir)).toEqual(['ssh.done.json']);
	});

	it('takes up what another started and did not finish', async () => {
		const taken = join(dir, 'ssh.undoing.json');
		const waiting = {
			area: 'ssh',
			armedAt: new Date(Date.now() - 900_000).toISOString(),
			deadline: new Date(Date.now() - 300_000).toISOString(),
			restore: { port: 22 }
		};
		await writeFile(taken, JSON.stringify(waiting));
		// taken a moment ago: whoever took it is at work
		await resumeUndo();
		expect(restored).toEqual([]);
		const old = new Date(Date.now() - 10 * 60_000);
		await utimes(taken, old, old);
		await resumeUndo();
		expect(restored).toEqual([{ port: 22 }]);
		expect(await readdir(dir)).toEqual(['ssh.done.json']);
	});

	// regression: the age of the record was that of the change, which a rename keeps
	it('knows when a record was taken, and looks again once whoever took it had its time', async () => {
		const taken = join(dir, 'ssh.undoing.json');
		const long = new Date(Date.now() - 20 * 60_000);
		await arm('ssh', { port: 22 });
		await utimes(join(dir, 'ssh.waiting.json'), long, long);
		let age = -1;
		onUndo('ssh', async () => {
			age = Date.now() - (await stat(taken)).mtimeMs;
		});
		await undo('ssh', false);
		expect(age).toBeGreaterThanOrEqual(0);
		expect(age).toBeLessThan(60_000);

		onUndo('ssh', (r: { port: number }) => {
			restored.push(r);
			return Promise.resolve();
		});
		const waiting = {
			area: 'ssh',
			armedAt: long.toISOString(),
			deadline: long.toISOString(),
			restore: { port: 2222 }
		};
		// (a trial begins without the note of the one before it)
		await rm(join(dir, 'ssh.done.json'), { force: true });
		await writeFile(taken, JSON.stringify(waiting));
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			await resumeUndo();
			expect(restored).toEqual([]);
			vi.advanceTimersByTime(4 * 60_000);
		} finally {
			vi.useRealTimers();
		}
		await vi.waitFor(() => expect(restored).toEqual([{ port: 2222 }]));
	});
});

describe('the process the timer starts', () => {
	it('does nothing for a name that is no area, and nothing when nothing waits', async () => {
		expect(await undoMain('everything')).toBe(2);
		expect(await undoMain(undefined)).toBe(2);
		expect(await undoMain('firewall')).toBe(0);
		expect(restored).toEqual([]);
	});

	it('puts back what is due and reports what it could not', async () => {
		await arm('ssh', { port: 22 });
		await due('ssh');
		failures = 2;
		expect(await undoMain('ssh')).toBe(1);
		await arm('ssh', { port: 22 });
		await due('ssh');
		expect(await undoMain('ssh')).toBe(0);
		expect(restored).toEqual([{ port: 22 }]);
	});
});
