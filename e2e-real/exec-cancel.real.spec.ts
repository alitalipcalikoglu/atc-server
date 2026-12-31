// A command inside a container on the real engine, cancelled and timed out (agent: docker.exec).
// Ending the docker client alone leaves the command running in the container; it must be gone when
// the call is over, or the next dump or restore of the same database starts beside it. Root and
// Docker; one small container that is removed again.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getOp } from '../agent/src/ops/registry.js';
import '../agent/src/ops/all.js';
import { needs } from './lib.js';

const ready = process.getuid?.() === 0 && existsSync('/var/run/docker.sock');
needs(ready, 'exec-cancel.real: skipped, it needs root and Docker');

const name = `atc-real-exec-${process.pid}`;
const docker = (...args: string[]): string =>
	execFileSync('docker', args, { encoding: 'utf8' }).trim();
/** The commands of the container that are still running, as `ps` inside it shows them. */
const inside = (): string => docker('exec', name, 'ps', '-o', 'args');

describe.skipIf(!ready)('a command inside a container that is ended from outside', () => {
	beforeAll(() => {
		docker('run', '-d', '--rm', '--name', name, 'alpine:3.22', 'sleep', '600');
	});
	afterAll(() => {
		try {
			docker('rm', '-f', name);
		} catch {
			/* gone */
		}
	});
	const op = getOp('docker.exec')!;
	const run = (cmd: string[], timeoutMs: number, signal: AbortSignal) =>
		op.handler(op.params.parse({ id: name, cmd, timeoutMs }) as never, {
			id: 't',
			emit: () => {},
			signal
		}) as Promise<{ exitCode: number }>;

	it('is gone from the container after a cancel, also one that does not listen', async () => {
		const stop = new AbortController();
		// ignores SIGTERM, as a dump in the middle of a table would not, to be sure of the kill
		const call = run(
			['sh', '-c', 'trap "" TERM; while :; do sleep 0.3; done # atc-cancel'],
			60_000,
			stop.signal
		);
		await expect.poll(inside, { timeout: 15_000 }).toContain('atc-cancel');
		stop.abort();
		// the docker client answers 0 when it is told to go: that must not read as a command that ran
		await expect(call).rejects.toMatchObject({ code: 'cancelled' });
		expect(inside()).not.toContain('atc-cancel');
	}, 60_000);

	it('is gone after its time limit, and the call says so', async () => {
		const call = run(['sh', '-c', 'sleep 300 # atc-timeout'], 1500, new AbortController().signal);
		await expect(call).rejects.toMatchObject({ code: 'timeout' });
		expect(inside()).not.toContain('atc-timeout');
	}, 60_000);

	it('ends a load that stands still, and none whose container works', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'atc-load-')), 'in.sql');
		writeFileSync(file, 'select 1;\n');
		const load = (cmd: string) =>
			op.handler(
				op.params.parse({
					...{ id: name, cmd: ['sh', '-c', cmd], stdinFile: file },
					...{ timeoutMs: 60_000, stallMs: 3000 }
				}) as never,
				{ id: 't', emit: () => {}, signal: new AbortController().signal }
			) as Promise<{ exitCode: number }>;
		await expect(load('cat >/dev/null; sleep 300 # atc-stands')).rejects.toMatchObject({
			code: 'timeout'
		});
		expect(inside()).not.toContain('atc-stands');
		const works =
			'cat >/dev/null; end=$(($(date +%s)+7)); while [ $(date +%s) -lt $end ]; do :; done';
		expect((await load(works)).exitCode).toBe(0);
		rmSync(dirname(file), { recursive: true });
	}, 60_000);

	it('leaves a command that ends by itself alone', async () => {
		const r = await run(['sh', '-c', 'echo done'], 30_000, new AbortController().signal);
		expect(r.exitCode).toBe(0);
		// the container itself still runs
		expect(inside()).toContain('sleep 600');
	}, 60_000);
});
