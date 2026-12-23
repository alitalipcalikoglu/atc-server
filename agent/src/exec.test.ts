import { describe, expect, it } from 'vitest';
import { exec, execLines, LINE_MAX } from './exec.ts';
import { withSignal } from './cancel.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

describe('exec', () => {
	it('captures stdout and exit code', async () => {
		const r = await exec('sh', ['-c', 'printf hi; exit 0']);
		expect(r).toEqual({ code: 0, stdout: 'hi', stderr: '' });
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
