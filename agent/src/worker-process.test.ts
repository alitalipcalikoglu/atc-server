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
const { chooseExpansion, startWorkers, hasMemoryMax } = await import('./worker-process.ts');
const {
	endLeftovers,
	leftoverWait,
	leftoverUnits,
	signalStrays,
	strayWorkers,
	workerMark,
	knownMarks,
	workersAlive,
	workerScopes
} = await import('./worker-leftovers.ts');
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

// regression: when the old workers could not be stopped this was only logged, and new work on the same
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

	// regression: one that cannot be killed was asked to end and looked for every few seconds
	it('are looked for less and less often, and asked to end only in the first rounds', async () => {
		const did: string[] = [];
		const waits: number[] = [];
		let rounds = 0;
		await endLeftovers({
			stop: () => (did.push('stop'), Promise.resolve()),
			kill: () => (did.push('kill'), rounds++, Promise.resolve()),
			alive: () => Promise.resolve(rounds < 8),
			pause: (ms) => (ms === undefined ? undefined : waits.push(ms), Promise.resolve())
		});
		expect(did.filter((d) => d === 'stop')).toHaveLength(3);
		expect(did.filter((d) => d === 'kill')).toHaveLength(8);
		expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
		expect(leftoverWait(40)).toBe(60_000);
	});

	// regression: started without systemd-run they are in no slice, live on after the agent, and nobody
	// looked for them; then a fixed mark was enough to be taken for one and killed
	it("are found outside the slice by this server's mark, with what they started", async () => {
		const mark = 'a'.repeat(64);
		const start = (value: string) =>
			spawn('env', [`${WORKER_MARK}=${value}`, 'sh', '-c', 'sleep 60 & echo $!; wait'], {
				stdio: ['ignore', 'pipe', 'ignore']
			});
		const own = start(mark);
		const other = spawn('env', [`${WORKER_MARK}=1`, 'sleep', '60'], { stdio: 'ignore' });
		const [line] = (await once(own.stdout, 'data')) as [Buffer];
		const inner = Number(line.toString());
		const found = await strayWorkers({ marks: [mark] });
		expect(found.map((s) => s.pid).sort()).toEqual([own.pid, inner].sort());
		const ended = Promise.all([once(own, 'close')]);
		await signalStrays(found, 'SIGKILL', { marks: [mark] });
		await ended;
		expect(await strayWorkers({ marks: [mark] })).toEqual([]);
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
		const o = { marks: [mark], proc, self: 1 };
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

	// regression: the mark changed with 1.59.0, and an update leaves workers of the release before running;
	// one that could not be written down was unknown to the next agent
	it("are known by the marks of the releases before too, and today's needs no file", async () => {
		const dir = await mkdtemp(join(tmpdir(), 'mark-'));
		const today = await workerMark();
		expect(today).toMatch(/^[0-9a-f]{64}$/);
		expect(await workerMark()).toBe(today);
		expect(await knownMarks(join(dir, 'none'))).toEqual([today, '1']);
		const kept = 'c'.repeat(64);
		await writeFile(join(dir, 'mark'), kept);
		const marks = await knownMarks(join(dir, 'mark'));
		expect(marks).toEqual([today, kept, '1']);
		// another start of the system: no worker of it can be left
		await mkdir(join(dir, 'sys/kernel/random'), { recursive: true });
		await writeFile(join(dir, 'sys/kernel/random/boot_id'), 'other');
		expect(await workerMark(dir)).not.toBe(today);
		for (const mark of marks) {
			const old = spawn('env', [`${WORKER_MARK}=${mark}`, 'sleep', '60'], { stdio: 'ignore' });
			await once(old, 'spawn');
			const own = async () => (await strayWorkers({ marks })).filter((s) => s.pid === old.pid);
			await vi.waitFor(async () => expect(await own()).toHaveLength(1));
			const ended = once(old, 'close');
			await signalStrays(await own(), 'SIGTERM', { marks });
			await ended;
		}
		await rm(dir, { recursive: true });
	});

	it('are found by the processes in the slice, not by the state of the unit', async () => {
		const root = await mkdtemp(join(tmpdir(), 'cgroup-'));
		const slice = join(root, 'system.slice', WORKER_SLICE);
		await writeFile(join(root, 'cgroup.controllers'), 'cpu');
		expect(await workersAlive(root)).toBe(false);
		const scope = join(slice, 'run-r0a.scope');
		await mkdir(scope, { recursive: true });
		await writeFile(join(scope, 'cgroup.events'), 'populated 1\nfrozen 0\n');
		expect(await workersAlive(root)).toBe(true);
		await writeFile(join(scope, 'cgroup.events'), 'populated 0\nfrozen 0\n');
		expect(await workersAlive(root)).toBe(false);
		await rm(root, { recursive: true });
	});

	// regression: the whole slice was stopped, and with it the scheduled tasks of the server's
	// owner that ran in it: they ended with every update of the panel
	it('are the scopes of the slice: a service that runs there is not ended with them', async () => {
		const root = await mkdtemp(join(tmpdir(), 'cgroup-'));
		const slice = join(root, 'system.slice', WORKER_SLICE);
		await writeFile(join(root, 'cgroup.controllers'), 'cpu');
		expect(await workerScopes(root)).toEqual([]);
		expect(await leftoverUnits(root)).toEqual([]);
		const unit = async (name: string, populated: 0 | 1) => {
			await mkdir(join(slice, name), { recursive: true });
			await writeFile(join(slice, name, 'cgroup.events'), `populated ${populated}\nfrozen 0\n`);
		};
		// a task of before 1.62.5 that is still running, and nothing else
		await unit('atc-task-0b6c.service', 1);
		await writeFile(join(slice, 'cgroup.events'), 'populated 1\nfrozen 0\n');
		expect(await workersAlive(root)).toBe(false);
		expect(await leftoverUnits(root)).toEqual([]);
		// two workers, one of them over already
		await unit('run-r1f.scope', 1);
		await unit('run-u22.scope', 0);
		expect(await workersAlive(root)).toBe(true);
		expect(await leftoverUnits(root)).toEqual(['run-r1f.scope']);
		await rm(root, { recursive: true });
		// control groups that cannot be read this way: the slice, as before
		const old = await mkdtemp(join(tmpdir(), 'cgroup-'));
		expect(await workerScopes(old)).toBeNull();
		expect(await leftoverUnits(old)).toEqual([WORKER_SLICE]);
		await rm(old, { recursive: true });
	});

	// regression: without systemd-run heavy work ran as everything else, and only the log said so
	it('without systemd-run heavy work goes last, says so, and gets its limits once they work', async () => {
		vi.useFakeTimers();
		try {
			host.systemd = -1;
			const limit = { out: '3075227648' };
			await startWorkers(1000, () => Promise.resolve(limit.out));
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
			// regression: systemd-run works, but systemd has no limit for the slice (its file
			// was not written, or never read): that is not "limited"
			limit.out = 'infinity';
			await startWorkers(60_000, () => Promise.resolve(limit.out));
			expect(workerState()).toBe('unlimited');
			expect(hasMemoryMax('3075227648')).toBe(true);
			expect(hasMemoryMax('infinity')).toBe(false);
			expect(hasMemoryMax('')).toBe(false);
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
