// audit 2026-12-23: what a step wrote went to the panel line by line, as fast as the step wrote
// and whether or not the panel kept up.
import { tmpdir, userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { FLOW_HEAD_LINES, FLOW_PAUSE_BYTES, FLOW_TAIL_LINES } from '../output-flow.ts';
import './jobs.ts';
import { callOp } from './op-call.ts';

type Line = { step: string; stream: string; line: string };
const user = userInfo().username;
let n = 0;
const job = (script: string, output: 'all' | 'log') => ({
	lockKey: `flow-test-${process.pid}-${++n}`,
	user,
	cwd: tmpdir(),
	env: {},
	path: [],
	steps: [{ name: 'write', cmd: 'bash', args: ['-c', script], timeoutMs: 60_000 }],
	output
});

describe('what a step writes on its way to the panel', () => {
	it('is measured when it is for people: the first and the newest lines, and how many between', async () => {
		const lines: Line[] = [];
		const r = await callOp(
			'job.runSteps',
			job('seq 1 300000; echo the-reason >&2', 'log'),
			(event, data) => void (event === 'log' && lines.push(data as Line))
		);
		expect(r.ok).toBe(true);
		const out = lines.filter((l) => l.stream === 'out');
		const gaps = lines.filter((l) => l.stream === 'sys' && l.line.includes('left out'));
		expect(gaps.length).toBeGreaterThan(0);
		const leftOut = gaps.reduce((sum, g) => sum + Number(/^-- (\d+) lines? /.exec(g.line)?.[1]), 0);
		// every line is either there or counted
		expect(out.length + leftOut).toBe(300_000);
		expect(out[0]?.line).toBe('1');
		expect(out.at(-1)?.line).toBe('300000');
		// what a failing step says last is never among the missing
		expect(lines.some((l) => l.stream === 'err' && l.line === 'the-reason')).toBe(true);
		// far fewer frames than lines: a second's worth for each second it took
		expect(out.length).toBeLessThan(20 * (FLOW_HEAD_LINES + FLOW_TAIL_LINES));
		expect(out.length).toBeGreaterThanOrEqual(FLOW_HEAD_LINES);
	});

	it('arrives whole, line by line, for a caller that reads it', async () => {
		const lines: Line[] = [];
		const r = await callOp(
			'job.runSteps',
			job('seq 1 50000; printf "%s\\n" "$(head -c 100000 /dev/zero | tr "\\0" a)"', 'all'),
			(event, data) => void (event === 'log' && lines.push(data as Line))
		);
		expect(r.ok).toBe(true);
		const out = lines.filter((l) => l.stream === 'out').map((l) => l.line);
		expect(out.length).toBe(50_001);
		expect(out.slice(0, 50_000).every((l, i) => l === String(i + 1))).toBe(true);
		// a long line the panel reads (a file as base64) stays one line
		expect(out[50_000]).toBe('a'.repeat(100_000));
	});

	it('makes the step wait while the panel has not read what was sent', async () => {
		// a panel that reads only when it is waited for: without the wait everything the step
		// writes would pile up in front of it
		let waiting = 0;
		let most = 0;
		let pauses = 0;
		let count = 0;
		const r = await callOp(
			'job.runSteps',
			job('seq 1 400000', 'all'),
			(event, data) => {
				if (event !== 'log') return;
				count++;
				waiting += JSON.stringify(data).length;
				most = Math.max(most, waiting);
			},
			{
				backlog: () => waiting,
				onDrain: (fn) => {
					pauses++;
					setTimeout(() => {
						waiting = 0;
						fn();
					}, 5);
				}
			}
		);
		expect(r.ok).toBe(true);
		// 400000 lines + the line that names the command
		expect(count).toBe(400_001);
		expect(pauses).toBeGreaterThan(3);
		// the bound, and what was read off the pipe before the pause took hold: a few reads on a
		// busy machine. Without the wait all of it piles up (some fifteen megabytes)
		expect(most).toBeLessThan(FLOW_PAUSE_BYTES + 4 * 1024 * 1024);
	});
});
