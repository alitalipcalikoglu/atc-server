import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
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
const {
	chooseExpansion,
	endLeftovers,
	signalStrays,
	startWorkers,
	strayWorkers,
	workerSecret,
	workersAlive
} = await import('./worker-process.ts');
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
	// looked for them; then a fixed mark was enough to be taken for one and killed
	it("are found outside the slice by this server's mark, with what they started", async () => {
		const mark = 'a'.repeat(64);
		const start = (value: string) =>
			spawn('env', [`${WORKER_MARK}=${value}`, 'sh', '-c', 'sleep 60 & echo $!; wait'], {
				stdio: ['ignore', 'pipe', 'ignore']
			});
		const own = start(mark);
		const other = start('1');
		const [line] = (await once(own.stdout, 'data')) as [Buffer];
		await once(other.stdout, 'data');
		const inner = Number(line.toString());
		const found = await strayWorkers({ mark });
		expect(found.map((s) => s.pid).sort()).toEqual([own.pid, inner].sort());
		const ended = Promise.all([once(own, 'close')]);
		await signalStrays(found, 'SIGKILL', { mark });
		await ended;
		expect(await strayWorkers({ mark })).toEqual([]);
		expect(other.exitCode).toBeNull();
		other.kill();
	});

	it("are only those of the agent's own service, and the same process at the signal", async () => {
		const proc = await mkdtemp(join(tmpdir(), 'proc-'));
		const mark = 'b'.repeat(64);
		const put = async (pid: number, group: string, started: number, value = mark) => {
			await mkdir(join(proc, String(pid)), { recursive: true });
			await writeFile(join(proc, `${pid}/cgroup`), `0::${group}\n`);
			await writeFile(join(proc, `${pid}/environ`), `A=1\0${WORKER_MARK}=${value}\0`);
			const rest = Array.from({ length: 30 }, (_, i) => (i === 18 ? started : i));
			await writeFile(join(proc, `${pid}/stat`), `${pid} (a ) b) S ${rest.join(' ')}\n`);
		};
		const service = '/system.slice/atc-agent.service';
		await put(1, service, 10);
		await put(2, service, 20);
		await put(3, '/user.slice/session-1.scope', 30);
		await put(4, service, 40, '1');
		await put(5, service, 50);
		const o = { mark, proc, self: 1 };
		const found = await strayWorkers(o);
		expect(found).toEqual([
			{ pid: 2, started: '20' },
			{ pid: 5, started: '50' }
		]);
		// the number went to another process, even one of ours
		await put(5, service, 51);
		const sent: number[] = [];
		await signalStrays(found, 'SIGTERM', o, (pid) => void sent.push(pid));
		expect(sent).toEqual([2]);
		await rm(proc, { recursive: true });
	});

	it('carry a mark made once, kept for the next agent and readable by root only', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'mark-'));
		const file = join(dir, 'run', 'mark');
		const first = await workerSecret(file);
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(await workerSecret(file)).toBe(first);
		expect((await stat(file)).mode & 0o777).toBe(0o600);
		await rm(dir, { recursive: true });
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
					'ATC_BACKGROUND_WORKER=',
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
