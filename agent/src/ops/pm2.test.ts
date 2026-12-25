import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, test } from 'vitest';
import { eachHeld, limited, notBack, parseEnviron, savedCount, tailLines } from './pm2.ts';

test('the log of a start leaves out what was there before it', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'atc-pm2-'));
	const file = join(dir, 'err.log');
	const old = 'old error\n';
	await writeFile(file, `${old}new 1\nnew 2\nnew 3\n`);
	expect(await tailLines(file, 2)).toEqual(['new 2', 'new 3']);
	expect(await tailLines(file, 10, old.length)).toEqual(['new 1', 'new 2', 'new 3']);
	expect(await tailLines(file, 2, old.length)).toEqual(['new 2', 'new 3']);
	// nothing new, and a log that was rotated meanwhile
	expect(await tailLines(file, 10, old.length + 18)).toEqual([]);
	expect(await tailLines(file, 10, 999)).toEqual(['old error', 'new 1', 'new 2', 'new 3']);
	await rm(dir, { recursive: true });
});

// reported 2026-12-25: pm2 must not be put to rest while apps are saved for it
test('counts the apps pm2 saved for its next start', () => {
	expect(savedCount('[{"name":"shop"},{"name":"blog"}]')).toBe(2);
	expect(savedCount('[]')).toBe(0);
	expect(savedCount('')).toBe(0);
	expect(savedCount('{"not":"a list"}')).toBe(0);
	expect(savedCount('[{"name":')).toBe(0);
});

test('a process environment block becomes KEY=value entries', () => {
	const block = Buffer.from('PATH=/usr/bin\0EMPTY=\0A=b=c\0garbage\0\0');
	expect(parseEnviron(block)).toEqual(['PATH=/usr/bin', 'EMPTY=', 'A=b=c']);
});

test('after a restart of pm2 only apps that ran before and run no more are missing', () => {
	const p = (name: string, status: string, pid = status === 'online' ? 9 : 0) => ({
		name,
		pm_id: 0,
		pid,
		pm2_env: { status }
	});
	const before = [p('a', 'online'), p('b', 'online'), p('b', 'online'), p('c', 'stopped')];
	expect(notBack(before, [p('a', 'online'), p('b', 'online'), p('c', 'stopped')])).toEqual([]);
	expect(notBack(before, [p('a', 'errored'), p('c', 'stopped')])).toEqual(['a', 'b']);
});

test('holds the limit of a process that has one, unless the runner of its instances does', () => {
	const d = (name: string, env: Record<string, unknown>) =>
		({ name, pm2_env: env }) as unknown as Parameters<typeof limited>[0][number];
	const list = [
		d('plain', { max_memory_restart: 100 * 1024 * 1024 }),
		d('no-limit', {}),
		d('zero', { max_memory_restart: 0 })
	];
	expect(limited(list).map((p) => p.name)).toEqual(['plain']);
	expect(limited([])).toEqual([]);
});

// audit 2026-12-23: an app that crashed after a few seconds was started again at once, for ever
describe('how a process that ended is started again', () => {
	it('gives every app a growing wait unless its file asked for a fixed one', async () => {
		const { restartOptions, BACKOFF_MS } = await import('./pm2.js');
		expect(restartOptions()).toEqual({ exp_backoff_restart_delay: BACKOFF_MS });
		expect(restartOptions({ delayMs: 3000, maxRestarts: 5 })).toEqual({
			restart_delay: 3000,
			max_restarts: 5
		});
		expect(restartOptions({ backoffMs: 500, delayMs: 3000, minUptimeMs: 2000 })).toEqual({
			exp_backoff_restart_delay: 500,
			min_uptime: 2000
		});
	});
});

// audit 2026-12-23: one app that could not be measured or restarted ended the round for all the
// apps after it, and the failure was written nowhere
describe('holding the memory limits, one app at a time', () => {
	it('goes on with the others, and says the name of the one that failed', async () => {
		const looked: string[] = [];
		const said: string[] = [];
		const say = {
			warn: (o: unknown, msg: string) =>
				void said.push(`warn ${(o as { name: string }).name}: ${msg}`),
			error: (o: unknown, msg: string) =>
				void said.push(`error ${(o as { name: string }).name}: ${msg}`)
		};
		const failures = new Map<string, number>();
		const look = (name: string) => {
			looked.push(name);
			return name === 'app-b' ? Promise.reject(new Error('pm2 timeout')) : Promise.resolve();
		};
		const names = ['app-a', 'app-b', 'app-c'];
		await eachHeld(names, look, say as never, failures);
		expect(looked).toEqual(names);
		expect(said).toEqual(['warn app-b: pm2: the memory limit of an app could not be looked at']);
		// louder once it goes on
		await eachHeld(names, look, say as never, failures);
		await eachHeld(names, look, say as never, failures);
		expect(said.at(-1)).toBe('error app-b: pm2: the memory limit of an app is not being held');
		// a look that works, or an app that is gone, starts the count again
		await eachHeld(['app-a', 'app-c'], look, say as never, failures);
		expect(failures.size).toBe(0);
	});
});
