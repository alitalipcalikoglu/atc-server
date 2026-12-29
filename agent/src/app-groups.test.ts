import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { APP_PROCESSES, appsUnlimited, placeApps, watchApps } from './app-groups.ts';
import { runningApps } from './memory-watch.ts';

vi.mock('./exec.ts', async (actual) => ({
	...(await actual<typeof import('./exec.ts')>()),
	exec: () => Promise.resolve({ stdout: 'yes\n', stderr: '' })
}));

// what it reads is this machine's
vi.mock('./app-memory.ts', async (actual) => ({
	...(await actual<typeof import('./app-memory.ts')>()),
	noteKills: () => Promise.resolve()
}));

let base = '';
let group = '';
let proc = '';
beforeEach(() => {
	base = mkdtempSync(join(tmpdir(), 'atc-groups-'));
	group = join(base, 'system.slice/pm2-root.service');
	proc = join(base, 'proc');
	mkdirSync(group, { recursive: true });
	writeFileSync(join(group, 'cgroup.subtree_control'), '');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const process = (pid: number, uid: number, limits = 'unlimited') => {
	mkdirSync(join(proc, String(pid)), { recursive: true });
	writeFileSync(join(proc, `${pid}/status`), `Uid:\t${uid}\t${uid}\nRssAnon:\t100 kB\n`);
	writeFileSync(join(proc, `${pid}/limits`), `Max processes   ${limits}   ${limits}   processes\n`);
	writeFileSync(join(proc, `${pid}/environ`), uid ? `pm_id=${pid}\0name=app${uid}\0` : '');
};
const procs = (name: string) => readFileSync(join(group, name, 'cgroup.procs'), 'utf8');

it('gives each account a group, and pm2 one of its own', async () => {
	process(10, 0);
	process(20, 490);
	process(30, 491, '2048');
	// the files of a folder keep what the kernel would have taken away: one look at a time
	writeFileSync(join(group, 'cgroup.procs'), '10\n20\n30\n');
	const limited: string[] = [];
	await placeApps({ group, proc, limit: (pid) => Promise.resolve(limited.push(pid)) });
	expect(procs('daemon')).toBe('10');
	expect(procs('app-490')).toBe('20');
	expect(procs('app-491')).toBe('30');
	expect(readFileSync(join(group, 'cgroup.subtree_control'), 'utf8')).toBe('+cpu +pids');
	// pm2 only: what an app says of its own limit is not asked, its group has one
	expect(new Set(limited)).toEqual(new Set(['10']));
});

it('moves what pm2 started since, and leaves pm2 where it is', async () => {
	process(10, 0);
	process(21, 490);
	mkdirSync(join(group, 'daemon'));
	writeFileSync(join(group, 'cgroup.procs'), '');
	writeFileSync(join(group, 'daemon/cgroup.procs'), '10\n21\n99\n');
	await placeApps({ group, proc, limit: () => Promise.resolve() });
	expect(procs('app-490')).toBe('21');
	expect(readdirSync(group).sort()).toEqual([
		'app-490',
		'cgroup.procs',
		'cgroup.subtree_control',
		'daemon'
	]);
});

// regression: "infinity" of the unit reads as the most the kernel allows, a number
it.each([
	['unlimited', 1],
	['64279', 1],
	['2048', 0]
])('pm2 with a limit of %s is given ours: %i', async (limits, times) => {
	process(10, 0, limits);
	writeFileSync(join(group, 'cgroup.procs'), '10\n');
	const limited = new Set<string>();
	await placeApps({ group, proc, limit: (pid) => Promise.resolve(limited.add(pid)) });
	expect(limited.size).toBe(times);
});

it('limits each group, also one made before it could be', async () => {
	process(10, 0);
	process(20, 490, '100');
	for (const name of ['daemon', 'app-490', 'app-491']) mkdirSync(join(group, name));
	writeFileSync(join(group, 'daemon/cgroup.procs'), '10\n20\n');
	for (const name of ['app-490', 'app-491']) writeFileSync(join(group, name, 'pids.max'), 'max\n');
	await placeApps({ group, proc, limit: () => Promise.resolve() });
	for (const name of ['app-490', 'app-491'])
		expect(readFileSync(join(group, name, 'pids.max'), 'utf8'), name).toBe(String(APP_PROCESSES));
});

it('does nothing when nothing was started, and where pm2 does not run', async () => {
	expect(await placeApps({ group: join(base, 'none'), proc })).toBe(0);
	process(10, 0);
	mkdirSync(join(group, 'daemon'));
	writeFileSync(join(group, 'daemon/cgroup.procs'), '10\n');
	expect(await placeApps({ group, proc })).toBe(0);
});

// the guard that ends what takes the memory of the server looked in the one group only
it('leaves the apps where the memory guard finds them', () => {
	process(20, 490);
	process(30, 491);
	for (const [name, pid] of [
		['app-490', '20'],
		['app-491', '30']
	] as const) {
		mkdirSync(join(group, name));
		writeFileSync(join(group, name, 'cgroup.procs'), `${pid}\n`);
	}
	expect(runningApps(base, proc).map((t) => t.name)).toEqual(['app490', 'app491']);
});

it('limits the processes to what the unit says', () => {
	const unit = readFileSync(new URL('../../install/pm2-root.service', import.meta.url), 'utf8');
	expect(unit).toContain(`\nLimitNPROC=${APP_PROCESSES}\n`);
	expect(unit).toMatch(/\nDelegate=cpu memory pids\n/);
});

// regression: five failed looks and it never looked again, until the agent was started anew
it('goes on looking when the system refuses the groups, says so, and holds the limits again', async () => {
	vi.useFakeTimers();
	try {
		let refused = true;
		let looks = 0;
		const hold = vi.fn(() => Promise.resolve());
		const place = () => {
			looks++;
			return refused ? Promise.reject(new Error('EROFS')) : Promise.resolve(0);
		};
		await watchApps(hold, place);
		expect(appsUnlimited()).toBe(false);
		await vi.advanceTimersByTimeAsync(40_000);
		expect(looks).toBe(5);
		expect(appsUnlimited()).toBe(true);
		// rarely from now on
		await vi.advanceTimersByTimeAsync(60_000);
		expect(looks).toBe(5);
		refused = false;
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(appsUnlimited()).toBe(false);
		expect(hold).toHaveBeenCalled();
		const seen = looks;
		await vi.advanceTimersByTimeAsync(20_000);
		expect(looks).toBe(seen + 2);
	} finally {
		vi.useRealTimers();
	}
});
