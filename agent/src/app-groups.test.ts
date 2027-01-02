import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
	APP_PROCESSES,
	appLimitsMissing,
	missingLimits,
	placeApps,
	watchApps
} from './app-groups.ts';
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
	base = tempDir('atc-groups-');
	group = join(base, 'system.slice/pm2-root.service');
	proc = join(base, 'proc');
	mkdirSync(group, { recursive: true });
	writeFileSync(join(group, 'cgroup.subtree_control'), '');
	writeFileSync(join(group, 'cgroup.controllers'), 'cpu io pids\n');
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
		'cgroup.controllers',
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

const realTimeout = globalThis.setTimeout;
/** Time goes by in steps, with a moment for the files that are read in each look. */
async function pass(ms: number): Promise<void> {
	for (let at = 0; at < ms; at += 10_000) {
		await vi.advanceTimersByTimeAsync(10_000);
		// regression: after a fixed 15 ms a busy machine still read, and the next step found no look to
		// start; a look that has ended has set the timer of the next one
		for (let tries = 0; tries === 0 || (vi.getTimerCount() === 0 && tries < 1000); tries++)
			await new Promise((r) => realTimeout(r, 15));
	}
}
const delegated = () => Promise.resolve(true);
/** A group of an app that runs, with what the kernel says of its limits; '' has no such file. */
function limits(name: string, of: { cpu: string; memory: string; pids: string }): void {
	mkdirSync(join(group, name), { recursive: true });
	writeFileSync(join(group, name, 'cgroup.procs'), '20\n');
	const files = { cpu: 'cpu.weight', memory: 'memory.max', pids: 'pids.max' };
	for (const [limit, file] of Object.entries(files)) {
		rmSync(join(group, name, file), { force: true });
		const value = of[limit as keyof typeof of];
		if (value) writeFileSync(join(group, name, file), `${value}\n`);
	}
}

it('hands on what the kernel has, memory by itself', async () => {
	writeFileSync(join(group, 'cgroup.controllers'), 'memory pids\n');
	process(10, 0);
	writeFileSync(join(group, 'cgroup.procs'), '10\n');
	await placeApps({ group, proc, limit: () => Promise.resolve() });
	expect(readFileSync(join(group, 'cgroup.subtree_control'), 'utf8')).toBe('+memory +pids');
});

// regression: a limit the kernel does not have was written nowhere, and that counted as held
it('names each limit that is not held, and only where an app runs', async () => {
	limits('app-490', { cpu: '100', memory: '', pids: '2048' });
	expect(await missingLimits(group)).toEqual(['memory']);
	limits('app-491', { cpu: '100', memory: '1000', pids: 'max' });
	expect(await missingLimits(group)).toEqual(['memory', 'pids']);
	for (const name of ['app-490', 'app-491']) writeFileSync(join(group, name, 'cgroup.procs'), '');
	expect(await missingLimits(group)).toEqual([]);
	expect(await missingLimits(join(base, 'none'))).toEqual([]);
});

it('tells of one missing limit without giving up on the others', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	try {
		limits('app-490', { cpu: '100', memory: '', pids: '2048' });
		const hold = vi.fn(() => Promise.resolve());
		let looks = 0;
		await watchApps(hold, { place: () => Promise.resolve(looks++ * 0), delegated, group, proc });
		// a moment without it is no news
		expect(appLimitsMissing()).toEqual([]);
		await pass(60_000);
		expect(appLimitsMissing()).toEqual(['memory']);
		const [asked, seen] = [hold.mock.calls.length, looks];
		await pass(60_000);
		// what is started is still moved at once, pm2 is not asked each time
		expect(looks).toBe(seen + 6);
		expect(hold.mock.calls.length).toBe(asked);
		limits('app-490', { cpu: '100', memory: '1000', pids: '2048' });
		await pass(10_000);
		expect(appLimitsMissing()).toEqual([]);
	} finally {
		vi.useRealTimers();
	}
});

// three files of every app were read every ten seconds, for limits that do not go by themselves
it('reads the limits back when they were written, and every few minutes', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	try {
		limits('app-490', { cpu: '100', memory: '1000', pids: '2048' });
		const hold = vi.fn(() => Promise.resolve());
		let started = 0;
		await watchApps(hold, { place: () => Promise.resolve(started), delegated, group, proc });
		expect(hold).toHaveBeenCalledTimes(1);
		// taken away from outside: seen within minutes, not at the next look
		limits('app-490', { cpu: '100', memory: '', pids: '2048' });
		await pass(60_000);
		expect(hold).toHaveBeenCalledTimes(1);
		await pass(5 * 60_000);
		expect(hold.mock.calls.length).toBeGreaterThan(1);
		expect(appLimitsMissing()).toEqual(['memory']);
		limits('app-490', { cpu: '100', memory: '1000', pids: '2048' });
		await pass(10_000);
		expect(appLimitsMissing()).toEqual([]);
		// something new was started: written and read back at once
		started = 1;
		limits('app-490', { cpu: '100', memory: '', pids: '2048' });
		await pass(60_000);
		expect(appLimitsMissing()).toEqual(['memory']);
	} finally {
		vi.useRealTimers();
	}
});

// regression: what the panel started was moved by the panel's own call; when writing its limit failed
// there, the watch had moved nothing itself and looked at the limits minutes later
it('writes the limits of what was moved outside its own look', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	try {
		const hold = vi.fn(() => Promise.resolve());
		await watchApps(hold, { place: () => Promise.resolve(0), delegated, group, proc });
		await pass(30_000);
		expect(hold).toHaveBeenCalledTimes(1);
		process(20, 490);
		writeFileSync(join(group, 'cgroup.procs'), '20\n');
		expect(await placeApps({ group, proc, limit: () => Promise.resolve() })).toBeGreaterThan(0);
		await pass(10_000);
		expect(hold.mock.calls.length).toBeGreaterThan(1);
	} finally {
		vi.useRealTimers();
	}
});

// regression: with a unit systemd keeps to itself nothing was looked at again, and nobody was told
it('says so when the groups are not left to it, and begins once they are', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	try {
		let yes = false;
		const place = vi.fn(() => Promise.resolve(0));
		const watch = { place, delegated: () => Promise.resolve(yes), group, proc };
		process(10, 0);
		process(20, 490);
		writeFileSync(join(group, 'cgroup.procs'), '10\n20\n');
		await watchApps(() => Promise.resolve(), watch);
		expect(appLimitsMissing()).toEqual(['cpu', 'memory', 'pids']);
		expect(place).not.toHaveBeenCalled();
		yes = true;
		await pass(5 * 60_000);
		expect(place).toHaveBeenCalled();
		expect(appLimitsMissing()).toEqual([]);
	} finally {
		vi.useRealTimers();
	}
});

// regression: five failed looks and it never looked again, until the agent was started anew
it('goes on looking when the system refuses the groups, says so, and holds the limits again', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	try {
		let refused = true;
		let looks = 0;
		const hold = vi.fn(() => Promise.resolve());
		limits('app-490', { cpu: '100', memory: '1000', pids: '2048' });
		const place = () => {
			looks++;
			return refused ? Promise.reject(new Error('EROFS')) : Promise.resolve(0);
		};
		await watchApps(hold, { place, delegated, group, proc });
		expect(appLimitsMissing()).toEqual([]);
		await pass(40_000);
		expect(looks).toBe(5);
		expect(appLimitsMissing()).toEqual(['cpu', 'memory', 'pids']);
		// rarely from now on
		await pass(60_000);
		expect(looks).toBe(5);
		refused = false;
		await pass(5 * 60_000);
		expect(appLimitsMissing()).toEqual([]);
		expect(hold).toHaveBeenCalled();
		const seen = looks;
		await pass(20_000);
		expect(looks).toBe(seen + 2);
	} finally {
		vi.useRealTimers();
	}
});
