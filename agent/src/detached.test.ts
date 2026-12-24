import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detachedArgs, followDetached, unitState, type UnitState } from './detached.ts';

const show = (o: Record<string, string>) =>
	Object.entries(o)
		.map(([k, v]) => `${k}=${v}`)
		.join('\n');

describe('what became of a detached run', () => {
	it('is read from what systemd says of its unit', () => {
		expect(unitState(show({ LoadState: 'not-found', ActiveState: 'inactive' }))).toEqual({
			state: 'none'
		});
		expect(unitState('')).toEqual({ state: 'none' });
		for (const [ActiveState, SubState] of [
			['activating', 'start-pre'],
			['active', 'running'],
			['deactivating', 'stop']
		] as const)
			expect(unitState(show({ LoadState: 'loaded', ActiveState, SubState }))).toEqual({
				state: 'running'
			});
		expect(
			unitState(
				show({
					LoadState: 'loaded',
					ActiveState: 'active',
					SubState: 'exited',
					Result: 'success',
					ExecMainStatus: '0'
				})
			)
		).toEqual({ state: 'ended', code: 0, result: 'success' });
		expect(
			unitState(
				show({
					LoadState: 'loaded',
					ActiveState: 'failed',
					SubState: 'failed',
					Result: 'exit-code',
					ExecMainStatus: '100'
				})
			)
		).toEqual({ state: 'ended', code: 100, result: 'exit-code' });
		// ended by the kernel for its memory with nothing said of its status: still a failure
		expect(
			unitState(
				show({
					LoadState: 'loaded',
					ActiveState: 'failed',
					Result: 'oom-kill',
					ExecMainStatus: '0'
				})
			)
		).toEqual({ state: 'ended', code: 1, result: 'oom-kill' });
		expect(unitState(show({ LoadState: 'loaded', ActiveState: 'inactive' }))).toEqual({
			state: 'none'
		});
	});
});

describe('the command line of a detached run', () => {
	it('names the unit, the file it writes to, what runs first and the environment', () => {
		const args = detachedArgs('atc-x.service', 'apt-get', ['-y', 'upgrade'], {
			log: '/run/atc-server/x.log',
			env: { DEBIAN_FRONTEND: 'noninteractive' },
			before: [['/usr/bin/dpkg', '--configure', '-a']],
			properties: ['Nice=19']
		});
		expect(args.slice(0, 2)).toEqual(['--unit', 'atc-x.service']);
		expect(args).toContain('--no-block');
		expect(args).toContain('RemainAfterExit=yes');
		expect(args).toContain('StandardOutput=append:/run/atc-server/x.log');
		expect(args).toContain('StandardError=append:/run/atc-server/x.log');
		// "-": a first step that fails does not stop the run
		expect(args).toContain('ExecStartPre=-/usr/bin/dpkg --configure -a');
		expect(args).toContain('Nice=19');
		expect(args[args.indexOf('-E') + 1]).toBe('DEBIAN_FRONTEND=noninteractive');
		expect(args.slice(args.indexOf('--'))).toEqual(['--', 'apt-get', '-y', 'upgrade']);
	});

	it('refuses what systemd would replace or a unit file cannot hold', () => {
		const o = { log: '/run/x.log' };
		expect(() => detachedArgs('u', 'sh', ['-c', 'echo $HOME'], o)).toThrow(/takes no/);
		expect(() => detachedArgs('u', 'echo', ['50%'], o)).toThrow(/takes no/);
		expect(() => detachedArgs('u', 'echo', ['a\nb'], o)).toThrow(/takes no/);
		expect(() => detachedArgs('u', 'echo', ['a'], { ...o, before: [['/bin/x', '%n']] })).toThrow(
			/takes no/
		);
	});
});

// audit 2026-12-23: a package upgrade ended with the agent that had started it
describe('reading a detached run along', () => {
	let dir: string;
	let log: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'detached-'));
		log = join(dir, 'run.log');
	});
	afterEach(() => rm(dir, { recursive: true }));
	const running: UnitState = { state: 'running' };

	it('hands on the lines as they are written and resolves with the end of the run', async () => {
		await writeFile(log, 'one\ntwo\npar');
		let now: UnitState = running;
		const seen: string[] = [];
		const done = followDetached('u', log, {
			onLine: (line) => seen.push(line),
			signal: new AbortController().signal,
			state: () => Promise.resolve(now),
			everyMs: 5
		});
		await expect.poll(() => seen).toEqual(['one', 'two']);
		await appendFile(log, 'tial\nthree\n');
		await expect.poll(() => seen).toEqual(['one', 'two', 'partial', 'three']);
		// written right before the end, and without a line end
		await appendFile(log, 'last');
		now = { state: 'ended', code: 3, result: 'exit-code' };
		await expect(done).resolves.toEqual({ code: 3, result: 'exit-code', lines: 5 });
		expect(seen.at(-1)).toBe('last');
	});

	it('lets the reader leave without touching the run, and the next reader go on where that one was', async () => {
		await writeFile(log, 'one\ntwo\n');
		const stop = new AbortController();
		const first: string[] = [];
		const left = followDetached('u', log, {
			onLine: (line) => first.push(line),
			signal: stop.signal,
			state: () => Promise.resolve(running),
			everyMs: 5
		});
		await expect.poll(() => first).toEqual(['one', 'two']);
		stop.abort();
		await expect(left).resolves.toBeNull();

		await appendFile(log, 'three\n');
		const again: [string, boolean][] = [];
		await expect(
			followDetached('u', log, {
				after: first.length,
				onLine: (line, replayed) => again.push([line, replayed]),
				signal: new AbortController().signal,
				state: () => Promise.resolve({ state: 'ended', code: 0, result: 'success' }),
				everyMs: 5
			})
		).resolves.toEqual({ code: 0, result: 'success', lines: 3 });
		expect(again).toEqual([
			['one', true],
			['two', true],
			['three', false]
		]);
	});

	it('fails when the run is gone without a word of its end, and takes a file that is not there yet', async () => {
		await expect(
			followDetached('u', log, {
				onLine: () => undefined,
				signal: new AbortController().signal,
				state: () => Promise.resolve({ state: 'none' }),
				everyMs: 5
			})
		).rejects.toMatchObject({ code: 'not_found' });
	});
});
