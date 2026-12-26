import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exec, execLines, LINE_MAX } from './exec.ts';
import { cleanup, withSignal } from './cancel.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

describe('exec', () => {
	it('captures stdout and exit code', async () => {
		const r = await exec('sh', ['-c', 'printf hi; exit 0']);
		expect(r).toEqual({ code: 0, stdout: 'hi', stderr: '' });
	});
	// audit 2026-12-23: each piece of the output was decoded by itself
	it('keeps a letter whose bytes arrive in two pieces', async () => {
		const r = await exec('sh', [
			'-c',
			"printf 'i\\305'; printf ' a\\304' >&2; sleep 0.3; printf '\\237le'; printf '\\261' >&2"
		]);
		expect(r.stdout).toBe('işle');
		expect(r.stderr).toBe(' aı');
	});

	it('rejects non-zero exit with exec_failed and stderr detail', async () => {
		await expect(exec('sh', ['-c', 'echo bad >&2; exit 3'])).rejects.toMatchObject({
			code: 'exec_failed',
			detail: { code: 3, stderr: 'bad\n' }
		} satisfies Partial<AgentError>);
	});
	it('accepts listed ok codes', async () => {
		const r = await exec('sh', ['-c', 'exit 1'], { okCodes: [0, 1] });
		expect(r.code).toBe(1);
	});
	it('kills the whole process group on timeout', async () => {
		const t0 = Date.now();
		await expect(exec('sh', ['-c', 'sleep 30 & wait'], { timeoutMs: 300 })).rejects.toMatchObject({
			code: 'timeout'
		});
		expect(Date.now() - t0).toBeLessThan(5000);
	});
	it('passes a clean environment', async () => {
		const r = await exec('sh', ['-c', 'echo "$DATABASE_URL-$LANG"'], { env: {} });
		expect(r.stdout.trim()).toBe('-C.UTF-8');
	});

	it('stops a command when the op it runs for is cancelled, without being handed the signal', async () => {
		const ac = new AbortController();
		const started = Date.now();
		const run = withSignal(ac.signal, () => exec('sleep', ['5']));
		setTimeout(() => ac.abort(), 50);
		await expect(run).rejects.toMatchObject({ code: 'cancelled' });
		expect(Date.now() - started).toBeLessThan(2000);
		ac.abort();
		await expect(withSignal(ac.signal, () => exec('true', []))).rejects.toMatchObject({
			code: 'cancelled'
		});
	});
});

// audit 2026-12-23: a cancelled command got SIGTERM alone and counted as over at once. One that did
// not listen ran on while the lock of its op was free again
describe('a command of exec that is ended', () => {
	const alive = (pid: number): boolean => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	/** A shell that ignores SIGTERM and says its number first. */
	const deaf = 'trap "" TERM; echo $$; while :; do sleep 0.2; done';

	it('is killed when it does not listen, and the call is over only once it is gone', async () => {
		for (const how of ['cancelled', 'timeout'] as const) {
			const ac = new AbortController();
			const started = Date.now();
			const run = exec('sh', ['-c', deaf], {
				signal: ac.signal,
				graceMs: 300,
				timeoutMs: how === 'timeout' ? 200 : 30_000
			});
			if (how === 'cancelled') setTimeout(() => ac.abort(), 200);
			const err = (await run.catch((e: unknown) => e)) as AgentError;
			expect(err.code).toBe(how);
			// not at the SIGTERM (200 ms) but after the kill that followed the grace
			expect(Date.now() - started).toBeGreaterThanOrEqual(450);
			expect(Date.now() - started).toBeLessThan(5000);
		}
	});

	it('leaves no process behind', async () => {
		const ac = new AbortController();
		let pid = 0;
		const run = execLines('sh', ['-c', deaf], {
			signal: ac.signal,
			timeoutMs: 30_000,
			graceMs: 200,
			onLine: (line) => void (pid ||= Number(line))
		});
		await expect.poll(() => pid).toBeGreaterThan(0);
		ac.abort();
		await run;
		expect(alive(pid)).toBe(false);
		// the same through exec: the shell writes its number into a file exec does not read
		const dir = await mkdtemp(join(tmpdir(), 'exec-'));
		const file = join(dir, 'pid');
		const stop = new AbortController();
		const own = exec('sh', ['-c', `echo $$ > ${file}; ${deaf}`], {
			signal: stop.signal,
			graceMs: 200
		});
		await expect.poll(() => readFile(file, 'utf8').catch(() => '')).toMatch(/^\d+\n$/);
		const shell = Number(await readFile(file, 'utf8'));
		stop.abort();
		await expect(own).rejects.toMatchObject({ code: 'cancelled' });
		expect(alive(shell)).toBe(false);
		await rm(dir, { recursive: true });
	});

	it('ends at once when it listens', async () => {
		const ac = new AbortController();
		const started = Date.now();
		const run = exec('sleep', ['30'], { signal: ac.signal });
		setTimeout(() => ac.abort(), 50);
		await expect(run).rejects.toMatchObject({ code: 'cancelled' });
		expect(Date.now() - started).toBeLessThan(1500);
	});

	// the listener was added without a look at the signal: a cancel that came before it was lost
	it('does not run for nobody when the cancel came before execLines began', async () => {
		const ac = new AbortController();
		ac.abort();
		const started = Date.now();
		const code = await execLines('sleep', ['30'], {
			signal: ac.signal,
			timeoutMs: 60_000,
			graceMs: 200,
			onLine: () => undefined
		});
		expect(code).not.toBe(0);
		expect(Date.now() - started).toBeLessThan(3000);
	});
});

// audit 2026-12-23: what puts things back after a failure ran under the cancelled signal of its
// op, where every command is refused before it starts
describe('steps that put things back', () => {
	it("run although the op was cancelled, and what they return or throw is the caller's", async () => {
		const ac = new AbortController();
		ac.abort();
		await withSignal(ac.signal, async () => {
			await expect(exec('true', [])).rejects.toMatchObject({ code: 'cancelled' });
			const r = await cleanup(() => exec('sh', ['-c', 'printf back']));
			expect(r.stdout).toBe('back');
			await expect(cleanup(() => exec('false', []))).rejects.toMatchObject({ code: 'exec_failed' });
			// and after it the op is as cancelled as before
			await expect(exec('true', [])).rejects.toMatchObject({ code: 'cancelled' });
		});
	});

	it('have a time limit of their own', async () => {
		const started = Date.now();
		await expect(cleanup(() => exec('sleep', ['30']), 150)).rejects.toMatchObject({
			code: 'cancelled'
		});
		expect(Date.now() - started).toBeLessThan(3000);
	});
});

describe('execLines', () => {
	const free = () => new AbortController().signal;
	// review (whole-project analysis): a line that never ended was held whole, however long
	it('hands a line without an end on in pieces of a bounded size', async () => {
		const sizes: number[] = [];
		const code = await execLines('sh', ['-c', "head -c 3000000 /dev/zero | tr '\\0' a"], {
			timeoutMs: 20_000,
			signal: free(),
			onLine: (l) => void sizes.push(l.length)
		});
		expect(code).toBe(0);
		expect(sizes.reduce((a, b) => a + b, 0)).toBe(3_000_000);
		expect(sizes.length).toBeGreaterThan(1);
		expect(Math.max(...sizes)).toBeLessThanOrEqual(LINE_MAX + 1024 * 1024);
	});
	// review: stderr went in with the records: a complaint of find came out as a match
	it('keeps the lines of stderr apart when asked', async () => {
		const lines: string[] = [];
		const errors: string[] = [];
		const code = await execLines('sh', ['-c', 'echo one; echo bad >&2; echo two; exit 1'], {
			timeoutMs: 5000,
			signal: free(),
			onLine: (l) => void lines.push(l),
			onError: (l) => void errors.push(l)
		});
		expect({ code, lines, errors }).toEqual({ code: 1, lines: ['one', 'two'], errors: ['bad'] });
	});
	// review: a command that did not end on SIGTERM held its caller (and a search its turn) forever
	it('kills a command that does not end on SIGTERM, and lets go of one that cannot be killed', async () => {
		const ac = new AbortController();
		const t0 = Date.now();
		const ending = execLines('sh', ['-c', 'trap "" TERM; while :; do sleep 0.05; done'], {
			timeoutMs: 60_000,
			signal: ac.signal,
			onLine: () => undefined,
			graceMs: 200
		});
		setTimeout(() => ac.abort(), 50);
		expect(await ending).not.toBe(0);
		expect(Date.now() - t0).toBeLessThan(3000);
	});
});

// a second compose file is handed to `docker compose` this way
describe('execLines with something to read', () => {
	it('gives it to the command and closes the input after it', async () => {
		const lines: string[] = [];
		const code = await execLines('cat', [], {
			timeoutMs: 10_000,
			signal: new AbortController().signal,
			input: 'one\ntwo\n',
			onLine: (l) => void lines.push(l)
		});
		expect(code).toBe(0);
		expect(lines).toEqual(['one', 'two']);
	});
	it('does not fail when the command ends without reading it', async () => {
		const code = await execLines('true', [], {
			timeoutMs: 10_000,
			signal: new AbortController().signal,
			input: 'x'.repeat(1_000_000),
			onLine: () => undefined
		});
		expect(code).toBe(0);
	});
});

// audit 2026-12-23: work that says how it is getting on had a limit on its whole time only
describe('a command that goes quiet', () => {
	const signal = new AbortController().signal;
	it('is ended when it wrote nothing for the time it is given, and the call says so', async () => {
		const started = Date.now();
		await expect(
			execLines('sh', ['-c', 'echo first; sleep 30'], {
				timeoutMs: 60_000,
				idleMs: 300,
				graceMs: 200,
				signal,
				onLine: () => undefined
			})
		).rejects.toMatchObject({ code: 'timeout' });
		expect(Date.now() - started).toBeLessThan(5000);
	});
	it('runs on for as long as it writes', async () => {
		const lines: string[] = [];
		const code = await execLines(
			'sh',
			['-c', 'for i in 1 2 3 4 5 6; do echo $i; sleep 0.15; done'],
			{ timeoutMs: 60_000, idleMs: 600, signal, onLine: (l) => void lines.push(l) }
		);
		expect(code).toBe(0);
		expect(lines).toHaveLength(6);
	});
});

// audit 2026-12-26: the pipe closed under what was still to be written, and the error ended the agent
it('outlives a command that ends before it read everything', async () => {
	const loose: Error[] = [];
	const catchAll = (e: Error) => loose.push(e);
	const had = process.listeners('uncaughtException');
	process.removeAllListeners('uncaughtException');
	process.on('uncaughtException', catchAll);
	try {
		for (let i = 0; i < 5; i++) {
			const r = await exec('sh', ['-c', 'exit 3'], { input: 'x'.repeat(2_000_000), okCodes: [3] });
			expect(r.code).toBe(3);
		}
		await new Promise((r) => setTimeout(r, 100));
	} finally {
		process.off('uncaughtException', catchAll);
		for (const l of had) process.on('uncaughtException', l);
	}
	expect(loose).toEqual([]);
});
