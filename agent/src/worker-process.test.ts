import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ systemd: 0 }));
/** systemd-run as its versions behave: the option exists from 254 on, 259 replaces by default. */
vi.mock('./exec.ts', async (orig) => ({
	...(await orig<typeof import('./exec.ts')>()),
	exec: (_cmd: string, args: string[]) => {
		const option = args.includes('--expand-environment=no');
		if (host.systemd < 0) return Promise.reject(new Error('no systemd'));
		if (option && host.systemd < 254) return Promise.reject(new Error('unrecognized option'));
		const text = args.at(-1)!;
		const replaced = host.systemd >= 259 && !option;
		return Promise.resolve({
			code: 0,
			stdout: replaced ? text.replace(/\$\{[^}]*\}/g, '') : text,
			stderr: ''
		});
	}
}));
const { chooseExpansion, endLeftovers, markedWorkers, startWorkers, workersAlive } =
	await import('./worker-process.ts');
const {
	asWorker,
	enableWorkers,
	holdWorkers,
	keepArguments,
	WORKER_MARK,
	WORKER_SLICE,
	workerCommand,
	workerState
} = await import('./worker.ts');
afterEach(() => keepArguments([]));

// found by the operating system runs in CI (Ubuntu 26.04): systemd-run emptied every ${…} of a
// script, so private submodules were never fetched
describe('chooseExpansion', () => {
	const args = () => workerCommand('bash', ['-c', 'x']).args;
	it.each([
		[249, false],
		[252, false],
		[255, true],
		[259, true]
	])('systemd %i: passes the option only where it is known (%s)', async (version, used) => {
		host.systemd = version;
		await chooseExpansion();
		expect(args().includes('--expand-environment=no')).toBe(used);
	});
});

// review: when the old workers could not be stopped this was only logged, and new work on the same
// folders and repositories began beside them
describe('the workers of an agent that is gone', () => {
	it('are asked, killed and waited for until none is left', async () => {
		const did: string[] = [];
		// five looks in each round before it is killed
		let left = 13;
		await endLeftovers({
			stop: () => (did.push('stop'), Promise.reject(new Error('timed out'))),
			kill: () => (did.push('kill'), Promise.resolve({ code: 0, stdout: '', stderr: '' })),
			// an answer that does not come is not "none left"
			alive: () =>
				--left === 7 ? Promise.reject(new Error('no answer')) : Promise.resolve(left > 0),
			pause: () => Promise.resolve()
		});
		expect(did).toEqual(['stop', 'kill', 'stop', 'kill', 'stop']);
	});

	// review: started without systemd-run they are in no slice, live on after the agent, and nobody
	// looked for them
	it('are found by their mark outside the slice, with what they started', async () => {
		const run = ['env', `${WORKER_MARK}=1`, 'sh', '-c', 'sleep 60 & echo $!; wait'];
		const child = spawn(run[0]!, run.slice(1), { stdio: ['ignore', 'pipe', 'ignore'] });
		const [line] = (await once(child.stdout, 'data')) as [Buffer];
		const inner = Number(line.toString());
		expect(await markedWorkers()).toEqual(expect.arrayContaining([child.pid, inner]));
		process.kill(inner);
		child.kill();
		await once(child, 'close');
		expect(await markedWorkers()).not.toContain(child.pid);
	});

	it('are found by the processes in the slice, not by the state of the unit', async () => {
		const root = await mkdtemp(join(tmpdir(), 'cgroup-'));
		const slice = join(root, 'system.slice', WORKER_SLICE);
		await writeFile(join(root, 'cgroup.controllers'), 'cpu');
		expect(await workersAlive(root)).toBe(false);
		await mkdir(slice, { recursive: true });
		await writeFile(join(slice, 'cgroup.events'), 'populated 1\nfrozen 0\n');
		expect(await workersAlive(root)).toBe(true);
		await writeFile(join(slice, 'cgroup.events'), 'populated 0\nfrozen 0\n');
		expect(await workersAlive(root)).toBe(false);
		await rm(root, { recursive: true });
	});

	// review: without systemd-run heavy work ran as everything else, and only the log said so
	it('without systemd-run heavy work goes last, says so, and gets its limits once they work', async () => {
		vi.useFakeTimers();
		try {
			host.systemd = -1;
			await startWorkers(1000);
			expect(workerState()).toBe('unlimited');
			expect(asWorker('tar', ['-x'], { uid: 1001 })).toEqual({
				cmd: 'nice',
				args: [
					'-n',
					'19',
					'env',
					'ATC_BACKGROUND_WORKER=1',
					'ionice',
					'-c3',
					'choom',
					'-n',
					'800',
					'--',
					'setpriv',
					'--reuid=1001'
				].concat(['--regid=1001', '--clear-groups', '--', 'tar', '-x'])
			});
			host.systemd = 255;
			await vi.advanceTimersByTimeAsync(1000);
			expect(workerState()).toBe('limited');
			expect(asWorker('tar', ['-x']).cmd).toBe('systemd-run');
		} finally {
			vi.useRealTimers();
			enableWorkers('plain');
		}
	});

	it('keep heavy work from starting while they run', () => {
		holdWorkers(true);
		try {
			expect(() => asWorker('restic', ['backup'])).toThrow(
				expect.objectContaining({ code: 'busy', detail: { leftover: true } })
			);
		} finally {
			holdWorkers(false);
		}
		expect(asWorker('restic', ['backup'])).toEqual({ cmd: 'restic', args: ['backup'] });
	});
});
